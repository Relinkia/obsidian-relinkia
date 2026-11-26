import { Notice } from 'obsidian';
import type { TabRenderer, TabContext } from './tab-renderer';
import type { NoteContextState, NoteConceptItem, SuggestionItem } from '../types/note-context';
import type {
  BacklinkItem,
  BacklinksResponse,
  OutgoingLinkItem,
  OutgoingLinksResponse,
} from '../types/notes';
import { ApiError } from '../services/api-error';
import {
  inscribeWikilink,
  resolveInscriptionTarget,
  type InscriptionTarget,
} from '../services/inscribe-wikilink';
import { reportRejection } from '../utils/report-rejection';
import { t } from '../i18n';

type SectionId = 'backlinks' | 'outgoing' | 'concepts' | 'connections' | 'similar';

/**
 * IMP-118 — message d'échec du retrait d'un lien hors note. L'API distingue deux 409 par
 * `reason` : `in_content` (le lien est dans le texte) et `stale` (le lien a changé entre la
 * lecture et le retrait : inscrit dans la note ou déjà retiré).
 */
function removalErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) {
    const reason =
      typeof error.data === 'object' && error.data !== null
        ? (error.data as { reason?: unknown }).reason
        : undefined;
    return reason === 'stale' ? t('reseau.removal.stale') : t('reseau.removal.inContent');
  }
  return error instanceof Error ? error.message : t('common.unknownError');
}

/**
 * Renderer complet de l'onglet Réseau (EPIC-OBS-010 — US-004).
 * Affiche 5 sections repliables :
 * - Backlinks
 * - Liens sortants
 * - Concepts détectés (valider/rejeter)
 * - Connexions possibles (valider/dismisser)
 * - Notes similaires
 */
export class ReseauTabRenderer implements TabRenderer {
  private ctx: TabContext;
  private container: HTMLElement | null = null;
  private currentNoteId: string | undefined;

  // --- État des sections (repliable) ---
  private sectionsState: Record<SectionId, boolean> = {
    backlinks: true,
    outgoing: true,
    concepts: true,
    connections: true,
    similar: true,
  };

  // --- Données chargées ---
  private backlinks: BacklinkItem[] | null = null;
  private outgoingLinks: OutgoingLinkItem[] | null = null;
  private concepts: NoteConceptItem[] | null = null;
  private connections: SuggestionItem[] | null = null;
  private similarNotes: Array<{ _id: string; title: string }> | null = null;

  /**
   * IMP-118 passe 2 (OBJ-9) — inscriptions faites dans cette session, clé `note:cible` → la sync
   * résoudra-t-elle le lien ? Tant que l'API renvoie le lien « Hors note », l'état affiché reste
   * « en attente » (ou « reste hors note ») : aucun « Inscrit ✓ » non vérifié.
   */
  private pendingInscriptions = new Map<string, boolean>();

  // --- Éléments DOM ---
  private sectionsEl: Record<SectionId, HTMLElement> = {} as Record<SectionId, HTMLElement>;

  constructor(ctx: TabContext) {
    this.ctx = ctx;
  }

  render(container: HTMLElement): void {
    this.container = container;
    container.empty();
    this.renderPlaceholder();
  }

  /**
   * Appelé par l'orchestrateur lors d'un changement d'état du contexte note.
   * Charge les données réseau si status === 'loaded' ou 'extracting'.
   */
  update(state?: unknown): void {
    if (!state) return;
    const contextState = state as NoteContextState;

    if (contextState.status === 'no-note' || contextState.status === 'idle') {
      this.renderPlaceholder();
      return;
    }

    // Nouveaux états intermédiaires
    if (contextState.status === 'loading') {
      this.renderStatusMessage('loading', t('panel.state.loading'));
      return;
    }
    if (contextState.status === 'not-connected') {
      this.renderStatusMessage('not-connected', t('panel.state.notConnected'));
      return;
    }
    if (contextState.status === 'not-synced') {
      this.renderStatusMessage('not-synced', t('panel.state.notSynced'));
      return;
    }
    if (contextState.status === 'error') {
      const msg =
        'message' in contextState && typeof contextState.message === 'string'
          ? contextState.message
          : t('panel.state.loadError');
      this.renderStatusMessage('error', msg);
      return;
    }

    if (contextState.status === 'loaded' || contextState.status === 'extracting') {
      this.currentNoteId = contextState.noteId;
      this.concepts = contextState.concepts;
      this.connections = contextState.suggestions;

      // CA5 (US-001 EPIC-066) — Badge enrichissement progressif
      if (
        contextState.conceptsExtractedAt === null ||
        contextState.conceptsExtractedAt === undefined
      ) {
        this.renderDripModeBadge();
      }

      this.renderReseauView();
    }
  }

  destroy(): void {
    this.container = null;
    this.backlinks = null;
    this.outgoingLinks = null;
    this.concepts = null;
    this.connections = null;
    this.similarNotes = null;
  }

  /**
   * Met à jour l'état de connexion WebSocket.
   * Appelé par AIPanelView lors de changements de connexion.
   */
  updateWsState(_state: unknown): void {
    // ReseauTabRenderer ne réagit pas activement aux changements WS.
    // Cette méthode est un placeholder pour compatibilité d'interface.
  }

  // =========================================================
  // === Rendu principal ===
  // =========================================================

  private renderPlaceholder(): void {
    const container = this.container;
    if (!container) return;
    container.empty();
    container.createEl('p', {
      cls: 'relinkia-placeholder',
      text: t('reseau.placeholder'),
    });
  }

  private renderStatusMessage(status: string, message: string): void {
    const container = this.container;
    if (!container) return;
    container.empty();
    container.createEl('p', {
      cls: `relinkia-placeholder relinkia-status-${status}`,
      text: message,
    });
  }

  /** Affiche un bandeau info en haut du panneau si les concepts ne sont pas encore enrichis. US-001 EPIC-066 */
  private renderDripModeBadge(): void {
    if (!this.container) return;
    const badge = this.container.createDiv({ cls: 'relinkia-drip-badge' });
    badge.createSpan({ text: '⏳ ' });
    badge.createSpan({ text: t('reseau.drip') });
  }

  private renderReseauView(): void {
    const container = this.container;
    if (!container || !this.currentNoteId) return;

    container.empty();

    // Charger les données réseau
    this.loadNetworkData().catch(reportRejection('chargement des données du réseau échoué'));

    // Créer le wrapper principal
    const wrapper = container.createDiv({ cls: 'relinkia-reseau-view' });

    // Rendre les 5 sections
    this.renderSection(wrapper, 'backlinks', '🔗', t('reseau.section.backlinks'));
    this.renderSection(wrapper, 'outgoing', '↗️', t('reseau.section.outgoing'));
    this.renderSection(wrapper, 'concepts', '⚡', t('reseau.section.concepts'));
    this.renderSection(wrapper, 'connections', '🔀', t('reseau.section.connections'));
    this.renderSection(wrapper, 'similar', '📊', t('reseau.section.similar'));
  }

  private renderSection(
    wrapper: HTMLElement,
    sectionId: SectionId,
    icon: string,
    label: string
  ): void {
    const details = document.createElement('details');
    details.className = 'relinkia-reseau-section';
    details.dataset.section = sectionId;
    details.open = this.sectionsState[sectionId];

    const summary = document.createElement('summary');
    summary.className = 'relinkia-reseau-summary';
    // TS-001 EPIC-OBS-006 (G24, REV-E `no-unsanitized`) : construction DOM, plus de chaîne HTML.
    summary.createSpan({ cls: 'relinkia-reseau-icon', text: icon });
    summary.append(' ');
    summary.createSpan({ cls: 'relinkia-reseau-label', text: label });
    summary.append(' ');
    summary.createSpan({ cls: 'relinkia-reseau-count' });

    summary.addEventListener('click', (e) => {
      e.preventDefault();
      this.toggleSection(sectionId);
    });

    details.appendChild(summary);

    // Contenu sectionnél — créé avec createDiv pour avoir les helpers Obsidian
    const content = (wrapper as Record<string, unknown>).createDiv({
      cls: 'relinkia-reseau-content',
    }) as HTMLElement;

    switch (sectionId) {
      case 'backlinks':
        this.renderBacklinksContent(content);
        break;
      case 'outgoing':
        this.renderOutgoingContent(content);
        break;
      case 'concepts':
        this.renderConceptsContent(content);
        break;
      case 'connections':
        this.renderConnectionsContent(content);
        break;
      case 'similar':
        this.renderSimilarNotesContent(content);
        break;
    }

    details.appendChild(content);
    wrapper.appendChild(details);
    this.sectionsEl[sectionId] = details;

    // Mettre à jour le count
    this.updateSectionCount(sectionId);
  }

  private renderBacklinksContent(container: HTMLElement): void {
    container.empty();
    const items = this.backlinks ?? [];
    if (items.length === 0) {
      container.createEl('p', { text: t('common.none') });
      return;
    }
    const ul = container.createEl('ul', { cls: 'relinkia-reseau-list' });
    for (const item of items) {
      const li = ul.createEl('li', { cls: 'relinkia-reseau-item' });
      const link = li.createEl('a', {
        cls: 'relinkia-reseau-link',
        text: item.title,
      });
      link.addEventListener('click', () => this.openNoteLink(item._id, item.title));
    }
  }

  private renderOutgoingContent(container: HTMLElement): void {
    container.empty();
    const items = this.outgoingLinks ?? [];
    if (items.length === 0) {
      container.createEl('p', { text: t('common.none') });
      return;
    }
    const ul = container.createEl('ul', { cls: 'relinkia-reseau-list' });
    for (const item of items) {
      const li = ul.createEl('li', { cls: 'relinkia-reseau-item' });
      const link = li.createEl('a', {
        cls: 'relinkia-reseau-link',
        text: item.title,
      });
      if (item.isOrphan) {
        link.classList.add('is-orphan');
        link.title = t('reseau.link.outdated');
      }
      link.addEventListener('click', () => this.openNoteLink(item._id, item.title));
      if (item.inContent === false) this.renderOutOfNoteControls(li, item);
    }
  }

  /**
   * IMP-118 — lien ajouté hors du markdown : indication « Hors note » (libellé Q2) + actions
   * « Inscrire dans la note » (écrit un wikilink vers le fichier de la cible dans le vault —
   * proposé seulement si la cible est une note du vault, décision PO D-OBJ1) et « Retirer »
   * (seulement si l'API déclare le lien retirable : garde R6 des liens legacy d'origine « contenu »).
   */
  private renderOutOfNoteControls(li: HTMLElement, item: OutgoingLinkItem): void {
    li.classList.add('is-out-of-note');
    const badge = li.createEl('span', {
      cls: 'relinkia-reseau-badge-out-of-note',
      text: t('reseau.outOfNote'),
    });
    badge.title = t('reseau.outOfNote.hint');
    const actions = li.createDiv({ cls: 'relinkia-reseau-link-actions' });
    const pending = this.pendingInscriptions.get(this.inscriptionKey(item._id));
    if (pending !== undefined) {
      this.renderInscriptionStatus(actions, pending);
    } else {
      const inscription = this.inscriptionTarget(item);
      if (inscription) {
        const inscribeBtn = actions.createEl('button', {
          cls: 'relinkia-reseau-btn relinkia-inscribe-btn',
          text: t('reseau.inscribe'),
        });
        inscribeBtn.addEventListener(
          'click',
          () => void this.inscribeOutOfNoteLink(item, inscription, inscribeBtn)
        );
      }
    }
    if (item.removable !== true) return;
    const removeBtn = actions.createEl('button', {
      cls: 'relinkia-reseau-btn relinkia-remove-link-btn',
      text: t('reseau.remove'),
    });
    removeBtn.addEventListener('click', () => void this.removeOutOfNoteLink(item._id, li));
  }

  private inscriptionKey(targetNoteId: string): string {
    return `${this.currentNoteId ?? ''}:${targetNoteId}`;
  }

  /** D-OBJ1 — source et cible doivent être des notes du vault (mapping noteId ↔ fichier). */
  private inscriptionTarget(item: OutgoingLinkItem): InscriptionTarget | null {
    const plugin = this.ctx.plugin;
    if (!this.currentNoteId || !plugin.noteMapping || !plugin.app?.vault) return null;
    return resolveInscriptionTarget(
      plugin.app,
      plugin.noteMapping.getByNoteId(this.currentNoteId),
      plugin.noteMapping.getByNoteId(item._id),
      item.title
    );
  }

  private renderInscriptionStatus(actions: HTMLElement, promotable: boolean): void {
    const status = actions.createEl('span', {
      cls: 'relinkia-inscribe-status',
      text: promotable ? t('reseau.inscribed.pending') : t('reseau.inscribed.outOfNote'),
    });
    status.title = promotable
      ? t('reseau.inscribed.pendingHint')
      : t('reseau.inscribed.outOfNoteHint');
  }

  private async inscribeOutOfNoteLink(
    item: OutgoingLinkItem,
    inscription: InscriptionTarget,
    button: HTMLButtonElement
  ): Promise<void> {
    button.disabled = true;
    try {
      const outcome = await inscribeWikilink(this.ctx.plugin.app, inscription);
      const link = `[[${inscription.linktext}]]`;
      new Notice(
        !inscription.promotable
          ? t('reseau.notice.inscribedOutOfNote', { link, title: item.title })
          : outcome === 'already-present'
            ? t('reseau.notice.alreadyPresent', { link })
            : t('reseau.notice.inscribed', { link })
      );
      this.pendingInscriptions.set(this.inscriptionKey(item._id), inscription.promotable);
      const actions = button.parentElement;
      button.remove();
      if (actions) this.renderInscriptionStatus(actions, inscription.promotable);
    } catch (error: unknown) {
      button.disabled = false;
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('reseau.notice.inscribeFailed', { message }));
    }
  }

  private async removeOutOfNoteLink(targetNoteId: string, li: HTMLElement): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.currentNoteId) return;
    try {
      await apiClient.delete(`notes/${this.currentNoteId}/links/${targetNoteId}`);
      li.remove();
      this.outgoingLinks = this.outgoingLinks?.filter((l) => l._id !== targetNoteId) ?? null;
      this.updateSectionCount('outgoing');
    } catch (error: unknown) {
      new Notice(t('reseau.notice.removeFailed', { message: removalErrorMessage(error) }));
    }
  }

  private renderConceptsContent(container: HTMLElement): void {
    container.empty();
    const items = this.concepts ?? [];
    if (items.length === 0) {
      container.createEl('p', { text: t('common.none') });
      return;
    }
    const list = container.createDiv({ cls: 'relinkia-reseau-actions-list' });
    for (const concept of items) {
      const card = list.createDiv({
        cls: 'relinkia-reseau-action-card relinkia-concept-card',
      });
      card.dataset.conceptId = concept._id;
      card.createEl('span', { cls: 'relinkia-reseau-card-title', text: concept.name });
      const actions = card.createDiv({ cls: 'relinkia-reseau-card-actions' });
      const validateBtn = actions.createEl('button', {
        cls: 'relinkia-reseau-btn relinkia-validate-btn',
        text: t('common.validate'),
      });
      const rejectBtn = actions.createEl('button', {
        cls: 'relinkia-reseau-btn relinkia-reject-btn',
        text: t('common.dismiss'),
      });
      validateBtn.addEventListener('click', () => void this.validateConcept(concept._id, card));
      rejectBtn.addEventListener('click', () => void this.rejectConcept(concept._id, card));
    }
  }

  private renderConnectionsContent(container: HTMLElement): void {
    container.empty();
    const items = this.connections ?? [];
    if (items.length === 0) {
      container.createEl('p', { text: t('common.none') });
      return;
    }
    const list = container.createDiv({ cls: 'relinkia-reseau-actions-list' });
    for (const connection of items) {
      const card = list.createDiv({
        cls: 'relinkia-reseau-action-card relinkia-connection-card',
      });
      card.dataset.targetNoteId = connection._id;
      const titleEl = card.createDiv({ cls: 'relinkia-reseau-card-header' });
      titleEl.createEl('span', {
        cls: 'relinkia-reseau-card-title',
        text: connection.title,
      });
      if (connection.relevanceScore) {
        titleEl.createEl('span', {
          cls: 'relinkia-reseau-confidence',
          text: `${(connection.relevanceScore * 100).toFixed(0)}%`,
        });
      }
      const actions = card.createDiv({ cls: 'relinkia-reseau-card-actions' });
      const validateBtn = actions.createEl('button', {
        cls: 'relinkia-reseau-btn relinkia-validate-btn',
        text: t('common.validate'),
      });
      const dismissBtn = actions.createEl('button', {
        cls: 'relinkia-reseau-btn relinkia-dismiss-btn',
        text: t('common.dismiss'),
      });
      validateBtn.addEventListener(
        'click',
        () => void this.validateConnection(connection._id, card)
      );
      dismissBtn.addEventListener('click', () => void this.dismissConnection(connection._id, card));
    }
  }

  private renderSimilarNotesContent(container: HTMLElement): void {
    container.empty();
    const items = this.similarNotes ?? [];
    if (items.length === 0) {
      container.createEl('p', { text: t('common.none') });
      return;
    }
    const ul = container.createEl('ul', { cls: 'relinkia-reseau-list' });
    for (const item of items) {
      const li = ul.createEl('li', { cls: 'relinkia-reseau-item' });
      const link = li.createEl('a', {
        cls: 'relinkia-reseau-link',
        text: item.title,
      });
      link.addEventListener('click', () => this.openNoteLink(item._id, item.title));
    }
  }

  private updateSectionCount(sectionId: SectionId): void {
    const el = this.sectionsEl[sectionId];
    if (!el) return;
    const count = this.getSectionCount(sectionId);
    const countEl = el.querySelector('.relinkia-reseau-count');
    if (countEl) {
      countEl.textContent = count > 0 ? `(${count})` : '';
    }
  }

  private getSectionCount(sectionId: SectionId): number {
    switch (sectionId) {
      case 'backlinks':
        return this.backlinks?.length ?? 0;
      case 'outgoing':
        return this.outgoingLinks?.length ?? 0;
      case 'concepts':
        return this.concepts?.length ?? 0;
      case 'connections':
        return this.connections?.length ?? 0;
      case 'similar':
        return this.similarNotes?.length ?? 0;
    }
  }

  // =========================================================
  // === Actions utilisateur ===
  // =========================================================

  private toggleSection(sectionId: SectionId): void {
    this.sectionsState[sectionId] = !this.sectionsState[sectionId];
    const el = this.sectionsEl[sectionId];
    if (el) {
      (el as HTMLDetailsElement).open = this.sectionsState[sectionId];
    }
  }

  private openNoteLink(_noteId: string, noteTitle: string): void {
    void this.ctx.plugin.app.workspace.openLinkText(noteTitle, '', false);
  }

  private async validateConcept(conceptId: string, cardEl: HTMLElement): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.currentNoteId) return;

    cardEl.classList.add('relinkia-concept-card--removing');
    try {
      await apiClient.post(`notes/${this.currentNoteId}/concepts/${conceptId}/validate`);
      setTimeout(() => {
        cardEl.remove();
        this.concepts = this.concepts?.filter((c) => c._id !== conceptId) ?? null;
        this.updateSectionCount('concepts');
      }, 300);
    } catch (error: unknown) {
      cardEl.classList.remove('relinkia-concept-card--removing');
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('reseau.notice.validateFailed', { message }));
    }
  }

  private async rejectConcept(conceptId: string, cardEl: HTMLElement): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.currentNoteId) return;

    cardEl.classList.add('relinkia-concept-card--removing');
    try {
      await apiClient.post(`notes/${this.currentNoteId}/concepts/${conceptId}/reject`);
      setTimeout(() => {
        cardEl.remove();
        this.concepts = this.concepts?.filter((c) => c._id !== conceptId) ?? null;
        this.updateSectionCount('concepts');
      }, 300);
    } catch (error: unknown) {
      cardEl.classList.remove('relinkia-concept-card--removing');
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('reseau.notice.dismissFailed', { message }));
    }
  }

  private async validateConnection(targetNoteId: string, cardEl: HTMLElement): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.currentNoteId) return;

    const buttons = cardEl.querySelectorAll<HTMLButtonElement>('.relinkia-reseau-btn');
    buttons.forEach((btn) => (btn.disabled = true));
    cardEl.classList.add('relinkia-connection-card--validating');

    try {
      await apiClient.post(`ai/suggestions/${this.currentNoteId}/validate`, {
        targetNoteId,
      });
      cardEl.empty();
      cardEl.classList.add('relinkia-connection-card--validated');
      cardEl.classList.remove('relinkia-connection-card--validating');
      cardEl.createEl('span', {
        cls: 'relinkia-validation-message',
        text: t('reseau.connection.validated'),
      });
      setTimeout(() => {
        cardEl.classList.add('relinkia-concept-card--removing');
        setTimeout(() => {
          cardEl.remove();
          this.connections = this.connections?.filter((c) => c._id !== targetNoteId) ?? null;
          this.updateSectionCount('connections');
          this.ctx.refreshBadge?.('reseau');
        }, 300);
      }, 1500);
    } catch (error: unknown) {
      cardEl.classList.remove('relinkia-connection-card--validating');

      if (error instanceof ApiError && error.status === 409) {
        cardEl.empty();
        cardEl.classList.add('relinkia-connection-card--validated');
        cardEl.createEl('span', {
          cls: 'relinkia-validation-message relinkia-validation-message--duplicate',
          text: t('reseau.connection.duplicate'),
        });
        setTimeout(() => {
          cardEl.classList.add('relinkia-concept-card--removing');
          setTimeout(() => {
            cardEl.remove();
            this.connections = this.connections?.filter((c) => c._id !== targetNoteId) ?? null;
            this.updateSectionCount('connections');
            this.ctx.refreshBadge?.('reseau');
          }, 300);
        }, 1500);
        return;
      }

      buttons.forEach((btn) => (btn.disabled = false));
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('reseau.notice.validateFailed', { message }));
    }
  }

  private async dismissConnection(targetNoteId: string, cardEl: HTMLElement): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.currentNoteId) return;

    cardEl.classList.add('relinkia-concept-card--removing');
    try {
      await apiClient.post(`ai/suggestions/${this.currentNoteId}/dismiss`, {
        targetNoteId,
      });
      setTimeout(() => {
        cardEl.remove();
        this.connections = this.connections?.filter((c) => c._id !== targetNoteId) ?? null;
        this.updateSectionCount('connections');
        this.ctx.refreshBadge?.('reseau');
      }, 300);
    } catch (error: unknown) {
      cardEl.classList.remove('relinkia-concept-card--removing');
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('reseau.notice.dismissFailed', { message }));
    }
  }

  // =========================================================
  // === Chargement données réseau ===
  // =========================================================

  private async loadNetworkData(): Promise<void> {
    if (!this.currentNoteId) return;
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    // Charger les données en parallèle
    await Promise.all([this.loadBacklinks(), this.loadOutgoingLinks(), this.loadSimilarNotes()]);

    // Re-rendre les sections mises à jour
    this.rerenderSections();
  }

  private async loadBacklinks(): Promise<void> {
    if (!this.currentNoteId) return;
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    try {
      const resp = await apiClient.get<BacklinksResponse>(
        `notes/${this.currentNoteId}/backlinks?limit=20`
      );
      this.backlinks = resp.items ?? [];
    } catch (error: unknown) {
      console.error('Erreur chargement backlinks:', error);
      this.backlinks = [];
    }
  }

  private async loadOutgoingLinks(): Promise<void> {
    if (!this.currentNoteId) return;
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    try {
      const resp = await apiClient.get<OutgoingLinksResponse>(
        `notes/${this.currentNoteId}/outgoing?limit=20`
      );
      this.outgoingLinks = resp.items ?? [];
      // IMP-118 passe 2 (OBJ-9) — une inscription est vérifiée par l'API : lien promu → oubliée
      for (const link of this.outgoingLinks) {
        if (link.inContent !== false)
          this.pendingInscriptions.delete(this.inscriptionKey(link._id));
      }
    } catch (error: unknown) {
      console.error('Erreur chargement liens sortants:', error);
      this.outgoingLinks = [];
    }
  }

  private async loadSimilarNotes(): Promise<void> {
    if (!this.currentNoteId) return;
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    try {
      // Utiliser graph-context comme contournement v1 (SPIKE-092)
      const resp = await apiClient.get<{
        nodes: Array<{ id: string; title: string }>;
      }>(`notes/${this.currentNoteId}/graph-context`);
      // Extraire les 5 premiers nœuds comme "similaires"
      this.similarNotes =
        resp.nodes?.slice(0, 5).map((n) => ({
          _id: n.id,
          title: n.title,
        })) ?? [];
    } catch (error: unknown) {
      console.error('Erreur chargement notes similaires:', error);
      this.similarNotes = [];
    }
  }

  private rerenderSections(): void {
    // Ré-rendre chaque section avec les données chargées
    for (const sectionId of Object.keys(this.sectionsEl) as SectionId[]) {
      const el = this.sectionsEl[sectionId];
      if (!el) continue;

      const content = el.querySelector('.relinkia-reseau-content');
      if (!content) continue;

      switch (sectionId) {
        case 'backlinks':
          this.renderBacklinksContent(content as HTMLElement);
          break;
        case 'outgoing':
          this.renderOutgoingContent(content as HTMLElement);
          break;
        case 'concepts':
          this.renderConceptsContent(content as HTMLElement);
          break;
        case 'connections':
          this.renderConnectionsContent(content as HTMLElement);
          break;
        case 'similar':
          this.renderSimilarNotesContent(content as HTMLElement);
          break;
      }

      this.updateSectionCount(sectionId);
    }
  }
}
