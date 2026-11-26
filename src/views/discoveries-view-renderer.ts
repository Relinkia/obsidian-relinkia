import { Menu, Modal, Notice, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import type { TabRenderer, TabContext } from './tab-renderer';
import type { NoteContextState } from '../types/note-context';
import type { DiscoveryItemFull, DiscoveryFilter, DiscoverySort } from '../types/api-discoveries';
import {
  patternLabel,
  FILTER_CHIPS,
  PATTERN_ICONS,
  PATTERN_CSS_VARS,
  PATTERN_CTA_LABEL_KEYS,
  SORT_OPTIONS,
} from '../types/api-discoveries';
import { reportRejection } from '../utils/report-rejection';
import { loadVaultLocal, saveVaultLocal } from '../utils/vault-local-storage';
import { getLocale, t } from '../i18n';

/**
 * Renderer complet de l'onglet Découvertes (EPIC-058 — US-001 + US-004).
 * US-001 : Affichage cards actives (new + seen).
 * US-002 : Barre de filtres chips par type de découverte.
 * US-004 : Boutons Traiter/Ignorer actifs + section Archive collapsible.
 * US-007 : États transitoires (skeleton, vide global, vide filtré, erreur).
 * DOM vanilla uniquement — pas de React, pas d'import @relinkia/*.
 * SPIKE-097 cleanup pattern : _handlers pour event listeners.
 */

const TOAST_DURATION_MS = 3000;

/** Réglages plugin étendus du tri persisté (clé hors `RelinkiaSettings`, écrite à l'exécution). US-006 CA4. */
type SortSettings = TabContext['plugin']['settings'] & { discoveriesActiveSort?: DiscoverySort };
/** Bannière d'accueil fermée : préférence propre au vault (US-008 CA2, `App.saveLocalStorage`). */
const ONBOARDING_DISMISSED_KEY = 'relinkia-discoveries-onboarding-dismissed';

/** Mappe une action UI de découverte vers le `targetStatus` attendu par le DTO backend
 *  (StateTransitionSchema : 'seen' | 'treated' | 'rejected_quality'). BUG-174. */
function toTargetStatus(
  action: 'seen' | 'treated' | 'dismissed'
): 'seen' | 'treated' | 'rejected_quality' {
  return action === 'dismissed' ? 'rejected_quality' : action;
}

/**
 * Note du vault résolue depuis l'identifiant serveur d'une découverte (BUG-817) : chemin d'un fichier
 * réel du vault et titre lisible (nom du fichier sans extension).
 */
interface ResolvedNote {
  path: string;
  title: string;
}

/**
 * Modale de sélection de note quand une découverte est liée à plusieurs notes (CA6).
 * BUG-817 : ne reçoit que des notes présentes dans le vault et affiche leur titre lisible, jamais un
 * identifiant serveur.
 */
class NotePickerModal extends Modal {
  private _notes: ResolvedNote[];
  private _onPick: (path: string) => void;

  constructor(app: App, notes: ResolvedNote[], onPick: (path: string) => void) {
    super(app);
    this._notes = notes;
    this._onPick = onPick;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', {
      cls: 'relinkia-note-picker-title',
      text: t('discoveries.notePicker.title'),
    });
    for (const note of this._notes) {
      const btn = contentEl.createEl('button', {
        cls: 'relinkia-note-picker-item',
        text: note.title,
      });
      btn.addEventListener('click', () => {
        this._onPick(note.path);
        this.close();
      });
    }
  }

  onClose(): void {
    const { contentEl } = this;
    contentEl.empty();
  }
}

export class DiscoveriesViewRenderer implements TabRenderer {
  private _ctx: TabContext;
  private _container: HTMLElement | null = null;
  private _currentNoteId: string | null = null;
  private _handlers: (() => void)[] = []; // SPIKE-097 pattern

  // US-001 — header
  private _headerEl: HTMLElement | null = null;
  private _scanBtn: HTMLButtonElement | null = null;
  private _isScanning = false;

  // US-002 — barre de filtres
  private _filterBarEl: HTMLElement | null = null;
  private _activeFilter: DiscoveryFilter = 'all';

  // US-006 — barre de tri
  private _sortBarEl: HTMLElement | null = null;
  private _activeSort: DiscoverySort = 'relevance';

  // US-004 — état interne
  private _activeItems: DiscoveryItemFull[] = [];
  private _archivedItems: DiscoveryItemFull[] = [];
  private _archiveOpen = false;
  private _mainEl: HTMLElement | null = null;
  private _archiveSectionEl: HTMLElement | null = null;
  private _archiveListEl: HTMLElement | null = null;
  private _archiveToggleEl: HTMLButtonElement | null = null;

  // US-004 — Task 1 (résumé global) + Task 2 (section actives collapsible)
  private _summaryEl: HTMLElement | null = null;
  private _activeSectionOpen = true; // ouvert par défaut (CA1-a)
  private _activeSectionEl: HTMLElement | null = null;
  private _activeToggleEl: HTMLButtonElement | null = null;
  private _activeListEl: HTMLElement | null = null;

  constructor(ctx: TabContext) {
    this._ctx = ctx;
  }

  render(container: HTMLElement): void {
    this._container = container;
    // CA5 — initialiser le filtre depuis les settings persistés
    // (plugin peut être absent dans les mocks de test utilisant `as any`)
    const saved: DiscoveryFilter | undefined = this._ctx.plugin?.settings?.discoveriesActiveFilter;
    this._activeFilter = saved ?? 'all';
    // CA4 US-006 — initialiser le tri depuis les settings persistés
    const sortSettings: SortSettings | undefined = this._ctx.plugin?.settings;
    const savedSort = sortSettings?.discoveriesActiveSort;
    this._activeSort = savedSort ?? 'relevance';
    container.empty();
    this._renderHeader(); // US-001 — header persistant
    this._renderFilterBar(); // US-002 — barre de filtres persistante
    this._renderSortBar(); // US-006 — barre de tri persistante
    this._initKeyboardNav(); // US-008 — navigation clavier + accessibilité
    this._renderOnboardingBanner(); // US-003 — CA1, CA5
    container.createDiv({ cls: 'relinkia-decouvertes-placeholder' }).createEl('p', {
      cls: 'relinkia-placeholder',
      text: t('discoveries.placeholder'),
    });
  }

  update(state?: unknown): void {
    const s = state as NoteContextState | undefined;
    if (!s || (s.status !== 'loaded' && s.status !== 'extracting')) return;
    if (!('noteId' in s) || !s.noteId) return;
    if (s.noteId === this._currentNoteId) return;
    this._currentNoteId = s.noteId;
    void this._loadAndRender();
  }

  destroy(): void {
    this._handlers.forEach((fn) => fn());
    this._handlers = [];
    this._container = null;
    this._currentNoteId = null;
    // US-001 — reset header
    this._headerEl = null;
    this._scanBtn = null;
    this._isScanning = false;
    // US-002 — reset filtre
    this._filterBarEl = null;
    this._activeFilter = 'all';
    // US-006 — reset tri
    this._sortBarEl = null;
    this._activeSort = 'relevance';
    // US-004 — reset état interne
    this._activeItems = [];
    this._archivedItems = [];
    this._archiveOpen = false;
    this._mainEl = null;
    this._archiveSectionEl = null;
    this._archiveListEl = null;
    this._archiveToggleEl = null;
    // Task 1 + Task 2
    this._summaryEl = null;
    this._activeSectionOpen = true;
    this._activeSectionEl = null;
    this._activeToggleEl = null;
    this._activeListEl = null;
  }

  /**
   * Déclenche le chargement global des découvertes (sans noteId).
   * À appeler depuis une vue indépendante (ItemView) qui ne dispose pas
   * de NoteContextService et donc ne reçoit pas de update().
   */
  loadGlobal(): void {
    void this._loadAndRender();
  }

  // =========================================================
  // === Header + Bouton Scanner (US-001) ===
  // =========================================================

  private _renderHeader(): void {
    if (!this._container) return;
    this._headerEl = this._container.createDiv({ cls: 'relinkia-decouvertes-header' });
    const left = this._headerEl.createDiv({ cls: 'relinkia-decouvertes-header-left' });
    const iconEl = left.createDiv({ cls: 'relinkia-decouvertes-header-icon' });
    setIcon(iconEl, 'sparkles');
    left.createEl('h2', {
      cls: 'relinkia-decouvertes-header-title',
      text: t('discoveries.view.title'),
    });
    this._scanBtn = this._headerEl.createEl('button', {
      cls: 'relinkia-decouvertes-scan-btn mod-cta',
      text: t('discoveries.scan'),
    });
    const scanHandler = () => {
      if (this._isScanning) return;
      void this._startScan();
    };
    this._scanBtn.addEventListener('click', scanHandler);
    this._handlers.push(() => this._scanBtn?.removeEventListener('click', scanHandler));
  }

  private async _startScan(): Promise<void> {
    if (!this._scanBtn) return;
    this._isScanning = true;
    this._scanBtn.disabled = true;
    this._scanBtn.textContent = t('discoveries.scanning');
    try {
      await this._loadAndRender();
    } finally {
      this._isScanning = false;
      if (this._scanBtn) {
        this._scanBtn.disabled = false;
        this._scanBtn.textContent = t('discoveries.scan');
      }
    }
  }

  private _clearContent(): void {
    if (!this._container) return;
    Array.from(this._container.children)
      .filter((el) => el !== this._headerEl && el !== this._filterBarEl && el !== this._sortBarEl)
      .forEach((el) => el.remove());
  }

  // =========================================================
  // === État de chargement skeleton (US-007) ===
  // =========================================================

  private _renderSkeleton(): void {
    if (!this._container) return;
    // US-007 CA1 — exactement 3 items placeholder animés (skeleton)
    for (let i = 0; i < 3; i++) {
      const item = this._container.createDiv({ cls: 'relinkia-skeleton-item' });
      item.createDiv({ cls: 'relinkia-skeleton-line relinkia-skeleton-line--title' });
      item.createDiv({ cls: 'relinkia-skeleton-line relinkia-skeleton-line--body' });
      item.createDiv({ cls: 'relinkia-skeleton-line relinkia-skeleton-line--footer' });
    }
  }

  // =========================================================
  // === Barre de filtres chips (US-002) ===
  // =========================================================

  private _renderFilterBar(): void {
    if (!this._container) return;
    this._filterBarEl = this._container.createDiv({ cls: 'relinkia-filter-bar' });

    for (const chip of FILTER_CHIPS) {
      const isActive = chip.key === this._activeFilter;
      const count =
        chip.key === 'all'
          ? this._activeItems.length
          : this._activeItems.filter((d) => d.patternType === chip.key).length;

      const btn = this._filterBarEl.createEl('button', {
        cls: isActive
          ? 'relinkia-filter-chip relinkia-filter-chip--active'
          : 'relinkia-filter-chip',
        text: `${t(chip.labelKey)} (${count})`,
      });
      btn.setAttribute('aria-pressed', String(isActive));

      const handler = () => {
        if (this._activeFilter === chip.key) return;
        this._activeFilter = chip.key;
        // CA5 — persister dans les settings
        const plugin = this._ctx.plugin;
        if (plugin?.settings) {
          plugin.settings.discoveriesActiveFilter = chip.key;
          plugin
            .saveSettings?.()
            .catch(reportRejection('persistance du filtre des découvertes échouée', true));
        }
        this._onFilterChange();
      };
      btn.addEventListener('click', handler);
      this._handlers.push(() => btn.removeEventListener('click', handler));
    }
  }

  private _updateFilterCounts(): void {
    if (!this._filterBarEl) return;
    const buttons = Array.from(
      this._filterBarEl.querySelectorAll<HTMLButtonElement>('.relinkia-filter-chip')
    );
    FILTER_CHIPS.forEach((chip, i) => {
      const btn = buttons[i];
      if (!btn) return;
      const count =
        chip.key === 'all'
          ? this._activeItems.length
          : this._activeItems.filter((d) => d.patternType === chip.key).length;
      btn.textContent = `${t(chip.labelKey)} (${count})`;
      const isActive = chip.key === this._activeFilter;
      btn.classList.toggle('relinkia-filter-chip--active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

  private _getFilteredItems(items: DiscoveryItemFull[]): DiscoveryItemFull[] {
    if (this._activeFilter === 'all') return items;
    return items.filter((d) => d.patternType === this._activeFilter);
  }

  private _onFilterChange(): void {
    if (!this._container) return;
    this._updateFilterCounts();
    this._clearContent();
    this._mainEl = null;
    this._archiveSectionEl = null;
    this._archiveListEl = null;
    this._archiveToggleEl = null;
    this._archiveOpen = false;
    // Task 1 + Task 2 reset
    this._summaryEl = null;
    this._activeSectionEl = null;
    this._activeToggleEl = null;
    this._activeListEl = null;

    // Si pas encore de données chargées — afficher le placeholder
    if (this._activeItems.length === 0 && this._archivedItems.length === 0) {
      this._container.createDiv({ cls: 'relinkia-decouvertes-placeholder' }).createEl('p', {
        cls: 'relinkia-placeholder',
        text: t('discoveries.placeholder'),
      });
      return;
    }

    this._renderOnboardingBanner();
    this._renderSummary(); // Task 1 — résumé global
    this._mainEl = this._container.createDiv({ cls: 'relinkia-decouvertes-main' });
    const filtered = this._getFilteredItems(this._activeItems);
    if (filtered.length > 0) {
      this._renderActiveSection(filtered); // Task 2 — section actives collapsible
    } else if (this._activeFilter !== 'all') {
      this._renderFilterEmptyState(); // CA6
    } else {
      this._renderEmptyState();
    }
    const filteredArchive = this._getFilteredItems(this._archivedItems);
    if (filteredArchive.length > 0) {
      this._renderArchiveSection();
    }
  }

  // =========================================================
  // === Barre de tri (US-006) ===
  // =========================================================

  private _renderSortBar(): void {
    if (!this._container) return;
    this._sortBarEl = this._container.createEl('button', {
      cls: 'relinkia-sort-btn',
    });
    this._updateSortBarLabel();

    const handler = (e: MouseEvent) => {
      const menu = new Menu();
      for (const option of SORT_OPTIONS) {
        menu.addItem((menuItem) =>
          menuItem
            .setTitle(t(option.labelKey))
            .setIcon(option.key === this._activeSort ? 'check' : '')
            .onClick(() => {
              if (this._activeSort === option.key) return;
              this._activeSort = option.key;
              // CA4 — persister dans les settings plugin
              const plugin = this._ctx.plugin;
              if (plugin?.settings) {
                const sortSettings: SortSettings = plugin.settings;
                sortSettings.discoveriesActiveSort = option.key;
                plugin
                  .saveSettings?.()
                  .catch(reportRejection('persistance du tri des découvertes échouée', true));
              }
              this._updateSortBarLabel();
              this._onSortChange();
            })
        );
      }
      menu.showAtMouseEvent(e);
    };
    this._sortBarEl.addEventListener('click', handler as EventListener);
    this._handlers.push(() =>
      this._sortBarEl?.removeEventListener('click', handler as EventListener)
    );
  }

  private _updateSortBarLabel(): void {
    if (!this._sortBarEl) return;
    const option = SORT_OPTIONS.find((o) => o.key === this._activeSort);
    this._sortBarEl.textContent = t('discoveries.sort.label', {
      option: t(option?.labelKey ?? 'discoveries.sort.relevance'),
    });
  }

  private _sortItems(items: DiscoveryItemFull[]): DiscoveryItemFull[] {
    const sorted = [...items];
    switch (this._activeSort) {
      case 'relevance':
        return sorted.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0));
      case 'recent':
        return sorted.sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      case 'oldest':
        return sorted.sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      case 'type': {
        return sorted.sort((a, b) => {
          const labelA = patternLabel(a.patternType);
          const labelB = patternLabel(b.patternType);
          return labelA.localeCompare(labelB, getLocale());
        });
      }
      default:
        return sorted;
    }
  }

  private _onSortChange(): void {
    if (!this._container) return;
    // Re-rendre la section active avec le nouveau tri
    if (this._activeSectionEl && this._activeListEl) {
      this._activeListEl.empty();
      const sorted = this._sortItems(this._getFilteredItems(this._activeItems));
      if (sorted.length > 0) {
        this._renderCards(sorted, this._activeListEl);
      } else if (this._activeFilter !== 'all') {
        this._renderFilterEmptyState(this._activeListEl);
      } else {
        this._renderEmptyState(this._activeListEl);
      }
    }
  }

  // =========================================================
  // === Navigation clavier (US-008) ===
  // =========================================================

  private _initKeyboardNav(): void {
    if (!this._container) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // Guard : champ texte — laisser passer sans interception
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

      const focusedCard = target.closest<HTMLElement>('.relinkia-discovery-card[tabindex="0"]');

      switch (e.key) {
        case 'r':
        case 'R':
          // CA5 — lancer le scan
          e.preventDefault();
          void this._startScan();
          break;
        case '1':
        case '2':
        case '3':
        case '4':
        case '5': {
          // CA6 — activer filtre 1–5 (Tout, Tension, Concept, Question, Voisinage)
          e.preventDefault();
          const idx = Number(e.key) - 1;
          const chipBtn =
            this._filterBarEl?.querySelectorAll<HTMLButtonElement>('.relinkia-filter-chip')[idx];
          chipBtn?.click();
          break;
        }
        case 'ArrowDown':
        case 'ArrowUp':
          if (focusedCard) {
            // CA1 — navigation entre cards (pas de wrap)
            e.preventDefault();
            this._moveCardFocus(focusedCard, e.key === 'ArrowDown' ? 1 : -1);
          }
          break;
      }
    };
    this._container.addEventListener('keydown', handler as EventListener);
    this._handlers.push(() =>
      this._container?.removeEventListener('keydown', handler as EventListener)
    );
  }

  private _moveCardFocus(currentCard: HTMLElement, direction: 1 | -1): void {
    if (!this._container) return;
    const cards = Array.from(
      this._container.querySelectorAll<HTMLElement>('.relinkia-discovery-card[tabindex="0"]')
    );
    const idx = cards.indexOf(currentCard);
    if (idx === -1) return;
    const nextIdx = idx + direction;
    if (nextIdx >= 0 && nextIdx < cards.length) {
      cards[nextIdx].focus();
    }
  }

  // =========================================================
  // === Bannière onboarding (US-003) ===
  // =========================================================

  private _renderOnboardingBanner(): void {
    if (!this._container) return;
    if (loadVaultLocal(this._ctx.plugin?.app, ONBOARDING_DISMISSED_KEY) === true) return; // CA3, CA4 ; US-008 CA2
    const banner = this._container.createDiv({ cls: 'relinkia-onboarding-banner' });
    // CA2 — titre explicatif
    banner.createEl('h3', {
      cls: 'relinkia-onboarding-banner-title',
      text: t('discoveries.onboarding.title'),
    });
    // CA2 — texte explicatif : connexions inattendues, 8 patterns
    banner.createEl('p', {
      cls: 'relinkia-onboarding-banner-text',
      text: t('discoveries.onboarding.text'),
    });
    // CA3 — bouton "Compris" (pas "✕")
    const closeBtn = banner.createEl('button', {
      cls: 'relinkia-onboarding-banner-close',
      text: t('discoveries.onboarding.dismiss'),
    });
    const handler = () => {
      saveVaultLocal(this._ctx.plugin?.app, ONBOARDING_DISMISSED_KEY, true); // CA3, CA4 ; US-008 CA2
      banner.remove(); // CA3 — disparition immédiate
    };
    closeBtn.addEventListener('click', handler);
    this._handlers.push(() => closeBtn.removeEventListener('click', handler)); // SPIKE-097
  }

  // =========================================================
  // === Chargement et rendu principal ===
  // =========================================================

  private async _loadAndRender(): Promise<void> {
    if (!this._container) return;
    const api = this._ctx.getApiClient();
    if (!api) return;

    this._clearContent(); // ← était : this._container.empty()
    this._mainEl = null;
    this._archiveSectionEl = null;
    this._archiveListEl = null;
    this._archiveToggleEl = null;
    // Task 1 + Task 2 reset
    this._summaryEl = null;
    this._activeSectionEl = null;
    this._activeToggleEl = null;
    this._activeListEl = null;
    this._renderSkeleton(); // US-007 CA1

    try {
      const all = await api.get<DiscoveryItemFull[]>('discoveries');
      if (!this._container) return; // guard après async

      // US-004 — split client-side : actives vs archivées
      // US-006 : pas de pre-sort recency — _sortItems applique le tri au rendu
      this._activeItems = all.filter((d) => d.status === 'new' || d.status === 'seen');
      this._archivedItems = all.filter((d) => d.status === 'treated' || d.status === 'dismissed');

      this._clearContent(); // ← était : this._container.empty()
      this._updateFilterCounts(); // US-002 — rafraîchir les compteurs chips
      this._renderOnboardingBanner(); // US-003 — CA1, CA5

      // Task 1 — résumé global
      this._renderSummary();

      // Zone principale (actives — filtrées)
      this._mainEl = this._container.createDiv({ cls: 'relinkia-decouvertes-main' });
      const filteredActive = this._getFilteredItems(this._activeItems); // US-002
      if (filteredActive.length > 0) {
        this._renderActiveSection(filteredActive); // Task 2 — section actives collapsible
      } else if (this._activeFilter !== 'all') {
        this._renderFilterEmptyState(); // CA6 — état vide spécifique au filtre
      } else {
        this._renderEmptyState();
      }

      // CA4 — section archive fermée par défaut (si items archivés filtrés)
      const filteredArchive = this._getFilteredItems(this._archivedItems); // US-002
      if (filteredArchive.length > 0) {
        this._renderArchiveSection();
      }

      // CA6 — transition new → seen (best-effort) + badge reset
      const newIds = this._activeItems.filter((d) => d.status === 'new').map((d) => d._id);
      if (newIds.length > 0) void this._markNewAsSeen(newIds);
    } catch {
      if (!this._container) return;
      this._clearContent();
      this._renderErrorState(() => void this._loadAndRender()); // US-007 CA4
    }
  }

  // =========================================================
  // === Rendu des états ===
  // =========================================================

  private _renderEmptyState(parent?: HTMLElement): void {
    const target = parent || this._mainEl;
    if (!target) return;
    // US-007 CA2 — état vide global avec icône + titre + sous-titre + bouton Scanner
    const wrapper = target.createDiv({ cls: 'relinkia-empty-state' });
    const iconEl = wrapper.createDiv({ cls: 'relinkia-empty-state-icon' });
    setIcon(iconEl, 'search');
    wrapper.createEl('h3', {
      cls: 'relinkia-empty-state-title',
      text: t('discoveries.empty.title'),
    });
    wrapper.createEl('p', {
      cls: 'relinkia-empty-state-subtitle',
      text: t('discoveries.empty.subtitle'),
    });
    const scanBtn = wrapper.createEl('button', {
      cls: 'relinkia-empty-state-scan-btn mod-cta',
      text: t('discoveries.scan'),
    });
    const handler = () => void this._startScan();
    scanBtn.addEventListener('click', handler);
    this._handlers.push(() => scanBtn.removeEventListener('click', handler));
  }

  private _renderFilterEmptyState(parent?: HTMLElement): void {
    const target = parent || this._mainEl;
    if (!target) return;
    // CA6 US-002 — état vide spécifique à un filtre actif
    target.createEl('p', {
      cls: 'relinkia-empty relinkia-empty--filtered',
      text: t('discoveries.empty.filtered'),
    });
  }

  // =========================================================
  // === État d'erreur (US-007 CA4) ===
  // =========================================================

  private _renderErrorState(retryFn: () => void): void {
    if (!this._container) return;
    // US-007 CA4 — icône warning + message + bouton Réessayer
    const wrapper = this._container.createDiv({ cls: 'relinkia-error-state' });
    const iconEl = wrapper.createDiv({ cls: 'relinkia-error-state-icon' });
    setIcon(iconEl, 'alert-triangle');
    wrapper.createEl('p', {
      cls: 'relinkia-error-state-message',
      text: t('discoveries.error.scan'),
    });
    wrapper.createEl('p', {
      cls: 'relinkia-error-state-hint',
      text: t('discoveries.error.hint'),
    });
    const retryBtn = wrapper.createEl('button', {
      cls: 'relinkia-error-state-retry-btn',
      text: t('common.retry'),
    });
    const handler = () => retryFn();
    retryBtn.addEventListener('click', handler);
    this._handlers.push(() => retryBtn.removeEventListener('click', handler));
  }

  // =========================================================
  // === Helpers rendu riche (US-003) ===
  // =========================================================

  private _getRelativeAge(createdAt: string): string {
    const diffDays = Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000);
    if (diffDays === 0) return t('common.today');
    // TS-003 : « il y a N jours / semaines / mois » formaté par Intl dans la langue de l'interface.
    const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'always' });
    if (diffDays < 7) return relative.format(-diffDays, 'day');
    const diffWeeks = Math.floor(diffDays / 7);
    if (diffWeeks < 5) return relative.format(-diffWeeks, 'week');
    return relative.format(-Math.floor(diffDays / 30), 'month');
  }

  /**
   * Identifiants serveur des notes impliquées dans une découverte.
   * BUG-817 : `GET /discoveries` renvoie `entities` en chaînes (identifiants de notes, de concepts ou
   * textes selon le type de découverte) ; une chaîne n'est retenue que si le mapping des notes
   * synchronisées la connaît comme note. La forme objet (`entity.noteId`) reste lue.
   */
  private _getNoteIds(item: DiscoveryItemFull): string[] {
    const ids = new Set<string>();
    if (item.noteId) ids.add(item.noteId);
    for (const entity of item.entities) {
      if (typeof entity === 'string') {
        if (this._ctx.plugin?.noteMapping?.getByNoteId(entity)) ids.add(entity);
      } else if (entity.noteId) {
        ids.add(entity.noteId);
      }
    }
    return Array.from(ids);
  }

  /**
   * BUG-817 : identifiant serveur → note du vault, par le mapping des notes synchronisées
   * (`noteMapping`), confirmé par un fichier réel du vault. Null si la note n'est pas synchronisée,
   * si son fichier n'existe plus, ou hors plugin (tests).
   */
  private _resolveNote(noteId: string): ResolvedNote | null {
    const plugin = this._ctx.plugin;
    const path = plugin?.noteMapping?.getByNoteId(noteId);
    if (!path) return null;
    const file = plugin.app?.vault?.getFileByPath(path);
    if (!file) return null;
    return { path: file.path, title: file.basename };
  }

  /** IMP-020 / BUG-817 : titre lisible de la note source, jamais son identifiant serveur. */
  private _getNoteTitle(noteId: string): string {
    return this._resolveNote(noteId)?.title ?? t('discoveries.source.missing');
  }

  private _scoreToDotCount(score: number | undefined): number {
    if (score === undefined || score < 0.2) return 1;
    if (score < 0.4) return 2;
    if (score < 0.6) return 3;
    if (score < 0.8) return 4;
    return 5;
  }

  private _renderDotsScore(parent: HTMLElement, fillCount: number): void {
    const scoreEl = parent.createDiv({ cls: 'relinkia-discovery-score' });
    scoreEl.setAttribute('role', 'img');
    scoreEl.setAttribute('aria-label', t('discoveries.score', { score: fillCount }));
    for (let i = 0; i < 5; i++) {
      scoreEl.createDiv({
        cls:
          i < fillCount
            ? 'relinkia-discovery-dot relinkia-discovery-dot--filled'
            : 'relinkia-discovery-dot',
      });
    }
  }

  private _openNote(noteIds: string[]): void {
    const app = this._ctx.plugin?.app;
    if (!app || noteIds.length === 0) return;
    // BUG-817 : les noteIds des découvertes sont des identifiants SERVEUR. Ils sont résolus en chemins
    // de fichiers RÉELS du vault (`_resolveNote`) ; `openLinkText` ne reçoit jamais un identifiant non
    // résolu, qui créerait une note vide `<id>.md` (TS-008 D6). Rien de résolu → message, rien d'ouvert.
    const notes = noteIds
      .map((id) => this._resolveNote(id))
      .filter((note): note is ResolvedNote => note !== null);
    if (notes.length === 0) {
      new Notice(t('discoveries.note.notFound'));
      return;
    }
    if (notes.length === 1) {
      // CA5 — note unique : ouvrir directement
      void app.workspace.openLinkText(notes[0].path, '', false);
      return;
    }
    // CA6 — notes multiples : modale de sélection (notes présentes seulement, titres lisibles)
    new NotePickerModal(app, notes, (path) => {
      void app.workspace.openLinkText(path, '', false);
    }).open();
  }

  private _renderCards(items: DiscoveryItemFull[], parent?: HTMLElement): void {
    const target = parent || this._mainEl;
    if (!target) return;
    const cardList = target.createDiv({ cls: 'relinkia-decouvertes-list' });
    for (const item of items) {
      this._renderCard(cardList, item);
    }
  }

  private _renderCard(parent: HTMLElement, item: DiscoveryItemFull): void {
    const card = parent.createDiv({ cls: 'relinkia-discovery-card' });
    card.setAttribute('tabindex', '0'); // US-008 CA1/CA10 — keyboard focusable

    // ─── Zone A : Icône type (CA1) ───
    const iconCssVar = PATTERN_CSS_VARS[item.patternType] ?? '--color-blue';
    const iconEl = card.createDiv({ cls: 'relinkia-discovery-card-icon' });
    card.setCssProps({ '--rlk-card-type-color': `var(${iconCssVar})` });
    setIcon(iconEl, PATTERN_ICONS[item.patternType] ?? 'circle-help');

    // ─── Zone B : Titre + méta (CA2) ───
    const body = card.createDiv({ cls: 'relinkia-discovery-card-body' });
    body.createEl('p', { cls: 'relinkia-discovery-card-title', text: item.narrative });

    // ─── IMP-020 : Titre note source ───
    if (item.noteId) {
      const sourceTitle = this._getNoteTitle(item.noteId);
      const sourceEl = body.createEl('p', {
        cls: 'relinkia-discovery-card-source',
        text: sourceTitle,
      });
      const sourceClickHandler = (e: MouseEvent) => {
        e.stopPropagation(); // ne pas déclencher le handler du corps de card
        this._openNote([item.noteId!]);
      };
      sourceEl.addEventListener('click', sourceClickHandler as EventListener);
      this._handlers.push(() =>
        sourceEl.removeEventListener('click', sourceClickHandler as EventListener)
      );
    }

    const typeLabel = patternLabel(item.patternType);
    const age = this._getRelativeAge(item.createdAt);
    const noteIds = this._getNoteIds(item);
    const notesText = t('common.noteCount', { count: noteIds.length });
    body.createEl('p', {
      cls: 'relinkia-discovery-card-meta',
      text: `${typeLabel} · ${age} · ${notesText}`,
    });

    // ─── Zone C : Score 5 dots (CA3) ───
    const fillCount = this._scoreToDotCount(item.relevanceScore);
    this._renderDotsScore(card, fillCount);

    // ─── CA6 : Clic sur le corps de la card (hors boutons) ───
    const clickHandler = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('.relinkia-discovery-actions')) return;
      this._openNote(noteIds);
    };
    card.addEventListener('click', clickHandler as EventListener);
    this._handlers.push(() => card.removeEventListener('click', clickHandler as EventListener));

    // ─── Zone D : Boutons action (CA4 CTA + CA5 Rejeter) ───
    const actions = card.createDiv({ cls: 'relinkia-discovery-actions' });
    const ctaLabel = t(PATTERN_CTA_LABEL_KEYS[item.patternType] ?? 'discoveries.cta.process');
    const ctaBtn = actions.createEl('button', {
      cls: 'relinkia-discovery-action-btn relinkia-discovery-cta-btn mod-cta',
      text: ctaLabel,
    });
    const rejectBtn = actions.createEl('button', {
      cls: 'relinkia-discovery-action-btn relinkia-discovery-reject-btn',
      text: t('common.dismiss'),
      attr: { 'aria-label': t('discoveries.dismiss.label') },
    });

    const ctaHandler = () => void this._handleAction(item, 'treated', card, ctaBtn, rejectBtn);
    ctaBtn.addEventListener('click', ctaHandler);
    this._handlers.push(() => ctaBtn.removeEventListener('click', ctaHandler));

    const rejectHandler = (e: MouseEvent) => {
      // CA2 — Menu de confirmation Obsidian
      const menu = new Menu();
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(t('discoveries.dismiss.confirm'))
          .setIcon('check')
          .onClick(() => void this._handleAction(item, 'dismissed', card, ctaBtn, rejectBtn))
      );
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(t('common.cancel'))
          .setIcon('x')
          .onClick(() => {
            /* CA4 — rien : card reste en actives */
          })
      );
      menu.showAtMouseEvent(e);
    };
    rejectBtn.addEventListener('click', rejectHandler as EventListener);
    this._handlers.push(() =>
      rejectBtn.removeEventListener('click', rejectHandler as EventListener)
    );

    // ─── CA2/CA3/CA4 US-008 — Navigation clavier card ───
    const cardKeydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
        // CA2 — Enter → ouvrir note
        e.preventDefault();
        this._openNote(noteIds);
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        // CA3 — Cmd+Enter → action principale
        e.preventDefault();
        ctaBtn.click();
      } else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) {
        // CA4 — Cmd+Backspace → menu de rejet
        e.preventDefault();
        rejectBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    };
    card.addEventListener('keydown', cardKeydownHandler as EventListener);
    this._handlers.push(() =>
      card.removeEventListener('keydown', cardKeydownHandler as EventListener)
    );
  }

  // =========================================================
  // === Actions utilisateur (CA1, CA2, CA8) ===
  // =========================================================

  private async _handleAction(
    item: DiscoveryItemFull,
    state: 'treated' | 'dismissed',
    cardEl: HTMLElement,
    treatBtn: HTMLButtonElement,
    dismissBtn: HTMLButtonElement
  ): Promise<void> {
    if (!this._container) return;
    const api = this._ctx.getApiClient();
    if (!api) return;

    // CA8 — désactiver les boutons pendant le PATCH (pas d'UI optimiste)
    treatBtn.disabled = true;
    dismissBtn.disabled = true;

    try {
      await api.patch<unknown>(`discoveries/${item._id}/state`, {
        targetStatus: toTargetStatus(state),
      });
      if (!this._container) return; // guard après async

      // CA1, CA3 — fade-out 200ms
      cardEl.addClass('relinkia-card-fade-out');
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      if (!this._container) return; // guard après async
      cardEl.remove();

      // Supprimer la card de la liste active
      this._activeItems = this._activeItems.filter((d) => d._id !== item._id);

      // Ajouter en tête de l'archive (état mis à jour)
      this._archivedItems = [{ ...item, status: state }, ...this._archivedItems];

      // Synchroniser les sections (Task 1 + Task 2 + archive)
      this._syncActiveSection();
      this._syncArchiveSection();

      // US-002 — mettre à jour les compteurs chips
      this._updateFilterCounts();

      // CA1, CA3 — toast de confirmation via Notice Obsidian
      const toastMsg =
        state === 'treated' ? t('discoveries.notice.treated') : t('discoveries.notice.dismissed');
      new Notice(toastMsg);
    } catch {
      // CA8 — en cas d'erreur : réactiver les boutons + toast
      treatBtn.disabled = false;
      dismissBtn.disabled = false;
      this._showToastError(t('discoveries.error.update'));
    }
  }

  // =========================================================
  // === Toast erreur (CA8) ===
  // =========================================================

  private _showToastError(message: string): void {
    if (!this._container) return;
    const toast = this._container.createEl('p', {
      cls: 'relinkia-discovery-toast-error',
      text: message,
    });
    setTimeout(() => {
      toast.remove();
    }, TOAST_DURATION_MS);
  }

  // =========================================================
  // === Task 1 — Résumé global (CA6) ===
  // =========================================================

  private _renderSummary(): void {
    if (!this._container) return;
    const activeCount = this._activeItems.length;
    const archivedCount = this._archivedItems.length;
    this._summaryEl = this._container.createDiv({ cls: 'relinkia-discoveries-summary' });
    this._summaryEl.textContent = t('discoveries.summary', {
      active: activeCount,
      archived: archivedCount,
    });
  }

  private _updateSummary(): void {
    if (!this._summaryEl) return;
    const activeCount = this._activeItems.length;
    const archivedCount = this._archivedItems.length;
    this._summaryEl.textContent = t('discoveries.summary', {
      active: activeCount,
      archived: archivedCount,
    });
  }

  // =========================================================
  // === Task 2 — Section Actives collapsible (CA1-CA5) ===
  // =========================================================

  private _renderActiveSection(items: DiscoveryItemFull[]): void {
    if (!this._mainEl) return;

    // CA1 — section actives (collapsible)
    this._activeSectionEl = this._mainEl.createDiv({ cls: 'relinkia-active-section' });

    // CA2 — toggle avec chevron (respectant _activeSectionOpen) et compteur filtré
    const filteredCount = this._getFilteredItems(items).length;
    const chevron = this._activeSectionOpen ? '▼' : '▶';
    this._activeToggleEl = this._activeSectionEl.createEl('button', {
      cls: 'relinkia-active-toggle',
      text: t('discoveries.section.active', { chevron, n: filteredCount }),
    });

    // CA1 — liste actives visible selon _activeSectionOpen
    this._activeListEl = this._activeSectionEl.createDiv({ cls: 'relinkia-active-list' });
    this._activeListEl.toggle(this._activeSectionOpen);

    // Rendre les cards actives filtrées — avec tri appliqué
    const filteredItems = this._sortItems(this._getFilteredItems(items));
    if (filteredItems.length > 0) {
      this._renderCards(filteredItems, this._activeListEl);
    } else if (this._activeFilter !== 'all') {
      this._renderFilterEmptyState(this._activeListEl);
    } else {
      this._renderEmptyState(this._activeListEl);
    }

    // CA3 — toggle collapsible
    const toggleHandler = () => {
      this._activeSectionOpen = !this._activeSectionOpen;
      const count = this._getFilteredItems(this._activeItems).length;

      if (this._activeToggleEl) {
        this._activeToggleEl.textContent = t('discoveries.section.active', {
          chevron: this._activeSectionOpen ? '▼' : '▶',
          n: count,
        });
      }

      if (this._activeListEl) {
        this._activeListEl.toggle(this._activeSectionOpen);
      }
    };

    this._activeToggleEl.addEventListener('click', toggleHandler);
    this._handlers.push(() => {
      this._activeToggleEl?.removeEventListener('click', toggleHandler);
    });
  }

  private _syncActiveSection(): void {
    const filteredActive = this._getFilteredItems(this._activeItems);

    if (!this._activeSectionEl) {
      // Première entrée en actives — créer la section si visible dans le filtre actif
      if (filteredActive.length > 0) {
        this._renderActiveSection(this._activeItems);
      }
      return;
    }

    // Mettre à jour le libellé du toggle
    if (this._activeToggleEl) {
      this._activeToggleEl.textContent = t('discoveries.section.active', {
        chevron: this._activeSectionOpen ? '▼' : '▶',
        n: filteredActive.length,
      });
    }

    // Si section ouverte — re-rendre la liste filtrée complète avec tri appliqué
    if (this._activeSectionOpen && this._activeListEl) {
      this._activeListEl.empty();
      const filtered = this._sortItems(this._getFilteredItems(this._activeItems));
      if (filtered.length > 0) {
        this._renderCards(filtered, this._activeListEl);
      } else if (this._activeFilter !== 'all') {
        this._renderFilterEmptyState(this._activeListEl);
      } else {
        this._renderEmptyState(this._activeListEl);
      }
    }

    // Mettre à jour le résumé global
    this._updateSummary();
  }

  // =========================================================
  // === Section Archive (CA4, CA5, CA6) ===
  // =========================================================

  private _renderArchiveSection(): void {
    if (!this._container) return;
    // Ne pas réinitialiser _archiveOpen ici — préserver l'état entre navigations (CA5, PATCH-060-001)

    this._archiveSectionEl = this._container.createDiv({ cls: 'relinkia-archive-section' });

    // CA4 — toggle (état préservé : ouvert ou fermé)
    const filteredCount = this._getFilteredItems(this._archivedItems).length;
    this._archiveToggleEl = this._archiveSectionEl.createEl('button', {
      cls: 'relinkia-archive-toggle',
      text: t('discoveries.section.archive', {
        chevron: this._archiveOpen ? '▼' : '▶',
        n: filteredCount,
      }),
    });

    // CA5 — liste des cards archive (visible si état préservé = ouvert, sinon rendu lazy)
    this._archiveListEl = this._archiveSectionEl.createDiv({ cls: 'relinkia-archive-list' });
    this._archiveListEl.toggle(this._archiveOpen);

    // Si archive déjà ouverte (état préservé) — re-rendre les items immédiatement
    if (this._archiveOpen) {
      const toRender = this._getFilteredItems(this._archivedItems);
      for (const archivedItem of toRender) {
        this._renderArchiveCard(this._archiveListEl, archivedItem);
      }
    }

    const toggleHandler = () => {
      this._archiveOpen = !this._archiveOpen;
      const count = this._getFilteredItems(this._archivedItems).length;

      if (this._archiveToggleEl) {
        this._archiveToggleEl.textContent = t('discoveries.section.archive', {
          chevron: this._archiveOpen ? '▼' : '▶',
          n: count,
        });
      }

      if (this._archiveListEl) {
        this._archiveListEl.toggle(this._archiveOpen);

        // CA5 — rendu lazy : seulement au premier toggle open
        if (this._archiveOpen && this._archiveListEl.childElementCount === 0) {
          const toRender = this._getFilteredItems(this._archivedItems);
          for (const archivedItem of toRender) {
            this._renderArchiveCard(this._archiveListEl, archivedItem);
          }
        }
      }
    };

    this._archiveToggleEl.addEventListener('click', toggleHandler);
    this._handlers.push(() => {
      this._archiveToggleEl?.removeEventListener('click', toggleHandler);
    });
  }

  /**
   * Synchronise la section archive après une action Traiter/Ignorer.
   * Crée la section si elle n'existe pas encore, met à jour le compteur
   * et re-rend les cards si l'archive est ouverte.
   * US-002 — filtre-aware : utilise _getFilteredItems(this._archivedItems).
   */
  private _syncArchiveSection(): void {
    const filteredArchive = this._getFilteredItems(this._archivedItems);

    if (!this._archiveSectionEl) {
      // Première entrée en archive — créer la section si visible dans le filtre actif
      if (filteredArchive.length > 0) {
        this._renderArchiveSection();
      }
      return;
    }

    // Mettre à jour le libellé du toggle
    if (this._archiveToggleEl) {
      this._archiveToggleEl.textContent = t('discoveries.section.archive', {
        chevron: this._archiveOpen ? '▼' : '▶',
        n: filteredArchive.length,
      });
    }

    // Si archive ouverte — re-rendre la liste filtrée complète
    if (this._archiveOpen && this._archiveListEl) {
      this._archiveListEl.empty();
      for (const archivedItem of filteredArchive) {
        this._renderArchiveCard(this._archiveListEl, archivedItem);
      }
    }
  }

  private _renderArchiveCard(parent: HTMLElement, item: DiscoveryItemFull): void {
    const card = parent.createDiv({
      cls: 'relinkia-discovery-card relinkia-discovery-card--archived',
    });

    // ─── Zone A : Icône type ───
    const iconCssVar = PATTERN_CSS_VARS[item.patternType] ?? '--color-blue';
    const iconEl = card.createDiv({ cls: 'relinkia-discovery-card-icon' });
    card.setCssProps({ '--rlk-card-type-color': `var(${iconCssVar})` });
    setIcon(iconEl, PATTERN_ICONS[item.patternType] ?? 'circle-help');

    // ─── Zone B : Badge statut + titre + méta ───
    const body = card.createDiv({ cls: 'relinkia-discovery-card-body' });
    body.createEl('p', { cls: 'relinkia-discovery-card-title', text: item.narrative });

    // ─── IMP-020 : Titre note source ───
    if (item.noteId) {
      const sourceTitle = this._getNoteTitle(item.noteId);
      const sourceEl = body.createEl('p', {
        cls: 'relinkia-discovery-card-source',
        text: sourceTitle,
      });
      const sourceClickHandler = (e: MouseEvent) => {
        e.stopPropagation();
        this._openNote([item.noteId!]);
      };
      sourceEl.addEventListener('click', sourceClickHandler as EventListener);
      this._handlers.push(() =>
        sourceEl.removeEventListener('click', sourceClickHandler as EventListener)
      );
    }

    const typeLabel = patternLabel(item.patternType);
    const statusLabel =
      item.status === 'treated' ? t('discoveries.status.treated') : t('discoveries.status.ignored');
    const age = this._getRelativeAge(item.createdAt);
    const noteIds = this._getNoteIds(item);
    const notesText = t('common.noteCount', { count: noteIds.length });
    const meta = body.createEl('p', { cls: 'relinkia-discovery-card-meta' });
    meta.createEl('span', {
      cls: `relinkia-discovery-badge-archived relinkia-discovery-badge--${item.status}`,
      text: statusLabel,
    });
    meta.appendText(` · ${typeLabel} · ${age} · ${notesText}`);
  }

  // =========================================================
  // === Transition new → seen (CA6 hérité US-001) ===
  // =========================================================

  private async _markNewAsSeen(ids: string[]): Promise<void> {
    const api = this._ctx.getApiClient();
    if (!api) return;
    await Promise.allSettled(
      ids.map((id) => api.patch<unknown>(`discoveries/${id}/state`, { targetStatus: 'seen' }))
    );
    this._ctx.refreshBadge?.('decouvertes'); // CA6 — badge reset
  }
}
