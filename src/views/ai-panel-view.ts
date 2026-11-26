import { ItemView, WorkspaceLeaf, MarkdownView } from 'obsidian';
import type RelinkiaPlugin from '../main';
import { GRAPH_VIEW_TYPE } from './graph-view';
import { NoteContextService } from '../services/note-context-service';
import type { TabContext, TabId } from './tab-renderer';
import { ConversationTabRenderer } from './conversation-tab-renderer';
import { ReseauTabRenderer } from './reseau-tab-renderer';
import { StimulerTabRenderer } from './stimuler-tab-renderer';
import { EvolutionTabRenderer } from './evolution-tab-renderer';
import { ScopeContextRenderer } from './scope-context-renderer';
import type { RelinkiaApiClient } from '../services/api-client';
import type { ConnectionCountResponse, InsightsCountResponse } from '../types/api-evolution';
import { reportRejection } from '../utils/report-rejection';
import { t } from '../i18n';

export const AI_PANEL_VIEW_TYPE = 'relinkia-panel';

/**
 * Panneau IA principal — orchestrateur 4 onglets.
 * Délègue le rendu de chaque onglet à un TabRenderer dédié.
 * EPIC-OBS-010 — TS-001, EPIC-059 — US-001
 */
export class AIPanelView extends ItemView {
  private plugin: RelinkiaPlugin;
  private activeTab: TabId;
  private tabContainers: Record<TabId, HTMLElement> = {} as Record<TabId, HTMLElement>;
  private tabButtons: Record<TabId, HTMLElement> = {} as Record<TabId, HTMLElement>;
  private noteNameEl: HTMLElement | null = null;
  private activeLeafHandler: (() => void) | null = null;
  private noteContextService: NoteContextService | null = null;
  private unsubscribeContext: (() => void) | null = null;
  private wsStateUnsubscribe: (() => void) | null = null;

  // Badge counts and DOM elements
  private badgeCounts: Partial<Record<TabId, number>> = {};
  private badgeEls: Partial<Record<TabId, HTMLElement>> = {};

  // Titre de la note active
  private currentNoteTitle = '';
  private currentNoteId: string | undefined = undefined;

  // Handlers Workbench
  private graphViewClosedHandler: (() => void) | null = null;

  // Renderers
  private conversationRenderer: ConversationTabRenderer | null = null;
  private reseauRenderer: ReseauTabRenderer | null = null;
  private stimulerRenderer: StimulerTabRenderer | null = null;
  private evolutionRenderer: EvolutionTabRenderer | null = null;
  private scopeContextRenderer: ScopeContextRenderer | null = null;

  /**
   * Récupère l'onglet actif sauvegardé pour une noteId donnée.
   * Retourne 'conversation' par défaut si noteId non trouvée ou undefined.
   */
  private getNoteTab(noteId: string | undefined): TabId {
    if (!noteId) return 'conversation';

    const tab = this.plugin.settings.noteTabMap?.[noteId];
    if (tab && ['conversation', 'reseau', 'stimuler', 'evolution', 'scope'].includes(tab)) {
      return tab as TabId;
    }

    return 'conversation';
  }

  /**
   * Sauvegarde l'onglet actif pour la noteId actuelle.
   * Gère la limite LRU : max 50 notes.
   * Appel à plugin.saveSettings() inclus.
   *
   * Comportement :
   * - Initialiser noteTabMap et noteTabMapOrder si absent
   * - Sauvegarder tabId pour noteId
   * - Mettre à jour l'ordre LRU : retirer noteId de son ancienne position, ajouter à la fin
   * - Si noteTabMapOrder.length > 50 : supprimer la plus ancienne entrée
   */
  private saveNoteTab(noteId: string | undefined, tabId: TabId): void {
    if (!noteId) return;

    // Initialiser les structures si absent
    if (!this.plugin.settings.noteTabMap) {
      this.plugin.settings.noteTabMap = {};
    }
    if (!this.plugin.settings.noteTabMapOrder) {
      this.plugin.settings.noteTabMapOrder = [];
    }

    // Sauvegarder l'onglet
    this.plugin.settings.noteTabMap[noteId] = tabId;

    // Mettre à jour l'ordre LRU
    const order = this.plugin.settings.noteTabMapOrder;
    const existingIdx = order.indexOf(noteId);
    if (existingIdx > -1) {
      order.splice(existingIdx, 1);
    }
    order.push(noteId);

    // Éviction LRU : limiter à 50 entrées
    const MAX_ENTRIES = 50;
    while (order.length > MAX_ENTRIES) {
      const oldestNoteId = order.shift();
      if (oldestNoteId) {
        delete this.plugin.settings.noteTabMap[oldestNoteId];
      }
    }

    // Persister
    this.plugin
      .saveSettings()
      .catch(reportRejection("sauvegarde de l'onglet actif par note échouée"));
  }

  /**
   * Migration unique au démarrage du plugin.
   * Détecte et migre les anciennes valeurs globales incompatibles :
   * 'suggestions' → 'conversation'
   * 'assistant' → 'conversation'
   *
   * Pas de persistance si aucune migration nécessaire.
   */
  private migrateGlobalActiveTab(): void {
    const saved = this.plugin.settings.activeTab as string;
    if (saved === 'suggestions' || saved === 'assistant' || saved === 'decouvertes') {
      this.plugin.settings.activeTab = 'conversation';
      this.plugin
        .saveSettings()
        .catch(reportRejection("sauvegarde de l'onglet actif migré échouée"));
    }
  }

  constructor(leaf: WorkspaceLeaf, plugin: RelinkiaPlugin) {
    super(leaf);
    this.plugin = plugin;

    // Effectuer la migration unique au démarrage
    this.migrateGlobalActiveTab();

    // Initialiser l'onglet actif (sera restauré lors du changement de note)
    this.activeTab = 'conversation';
  }

  getViewType(): string {
    return AI_PANEL_VIEW_TYPE;
  }

  getDisplayText(): string {
    return 'Relinkia';
  }

  getIcon(): string {
    return 'brain';
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('relinkia-panel');

    this.renderHeader(contentEl);
    this.renderTabContent(contentEl);
    this.renderFooter(contentEl);

    // Construire le TabContext
    const ctx: TabContext = {
      plugin: this.plugin,
      getApiClient: () => this.plugin.apiClient,
      getNoteContextService: () => this.noteContextService,
      getCurrentNoteId: () => this.currentNoteId,
      getCurrentNoteTitle: () => this.currentNoteTitle,
      refreshBadge: (tabId: string) => this._refreshBadge(tabId as TabId),
      getWebSocketService: () => this.plugin.wsService ?? null,
      setActiveTab: (tabId: TabId) => this.switchTab(tabId),
      openDecouvertesView: () => {
        void this.plugin.openDecouvertesView();
      },
    };

    // Instancier les renderers
    this.conversationRenderer = new ConversationTabRenderer(ctx);
    this.reseauRenderer = new ReseauTabRenderer(ctx);
    this.stimulerRenderer = new StimulerTabRenderer(ctx);
    this.evolutionRenderer = new EvolutionTabRenderer(ctx);
    this.scopeContextRenderer = new ScopeContextRenderer(ctx);

    // Rendre tous les onglets immédiatement pour que les containers soient prêts avant le subscribe (BUG-034)
    this.conversationRenderer?.render(this.tabContainers['conversation']);
    this.reseauRenderer?.render(this.tabContainers['reseau']);
    this.stimulerRenderer?.render(this.tabContainers['stimuler']);
    this.evolutionRenderer?.render(this.tabContainers['evolution']);
    this.scopeContextRenderer?.render(this.tabContainers['scope']);

    // Initialiser NoteContextService
    this.noteContextService = new NoteContextService(
      () => this.plugin.apiClient,
      this.plugin.noteMapping,
      this.plugin.wsService,
      (vaultPath) => {
        this.plugin
          .forceSyncFile(vaultPath)
          .catch(reportRejection('synchronisation forcée de la note échouée'));
      }
    );

    this.unsubscribeContext = this.noteContextService.subscribe((state) => {
      this.reseauRenderer?.update(state);
      this.stimulerRenderer?.update(state);
      this.evolutionRenderer?.update(state);
      this.scopeContextRenderer?.update(state);
      if ((state.status === 'loaded' || state.status === 'extracting') && state.noteId) {
        this.currentNoteId = state.noteId;
      }
      if (this.plugin.wsService) {
        this.reseauRenderer?.updateWsState(this.plugin.wsService.connectionState);
      }
    });

    // S'abonner à l'état WS
    this.subscribeToWsState();

    // Écouter les changements de note active
    let isFirstLoad = true;

    const findMarkdownView = (): MarkdownView | null => {
      const active = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (active) return active;
      let found: MarkdownView | null = null;
      this.app.workspace.iterateRootLeaves((leaf) => {
        if (!found && leaf.view instanceof MarkdownView) {
          found = leaf.view;
        }
      });
      return found;
    };

    this.activeLeafHandler = () => {
      const mostRecentLeaf = this.app.workspace.getMostRecentLeaf();
      const isGraphLeaf = mostRecentLeaf?.view.getViewType() === GRAPH_VIEW_TYPE;
      if (isGraphLeaf) {
        this.conversationRenderer?.setGraphMode(true);
        return;
      }

      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);

      if (activeView && this.conversationRenderer) {
        // Quitter le mode graphe si on revient sur une note
        this.conversationRenderer.setGraphMode(false);
      }

      if (!activeView) {
        if (isFirstLoad) {
          const fallbackView = findMarkdownView();
          if (fallbackView?.file) {
            isFirstLoad = false;
            const vaultPath = fallbackView.file.path;
            const fileName = fallbackView.file.basename;
            this.currentNoteTitle = fileName;
            if (this.noteNameEl) {
              this.noteNameEl.textContent = `📄 ${fileName}`;
            }
            const mappingEntry = this.plugin.noteMapping.getByPath(vaultPath);
            this.currentNoteId = mappingEntry?.noteId;
            this.noteContextService?.loadImmediate(vaultPath);
          }
        }
        return;
      }

      const vaultPath = activeView.file?.path ?? null;
      const fileName = activeView.file?.basename ?? '';
      this.currentNoteTitle = fileName;
      if (this.noteNameEl) {
        this.noteNameEl.textContent = fileName ? `📄 ${fileName}` : '';
      }

      const newNoteId = vaultPath
        ? this.plugin.noteMapping.getByPath(vaultPath)?.noteId
        : undefined;

      if (newNoteId !== this.currentNoteId) {
        this.currentNoteId = newNoteId;

        // === NOUVEAU : restaurer l'onglet sauvegardé pour cette note ===
        const savedTab = this.getNoteTab(newNoteId);
        if (savedTab !== this.activeTab) {
          this.switchTab(savedTab);
        }

        // === Charger les badges pour la nouvelle note ===
        if (newNoteId) void this._loadBadges(newNoteId);

        this.conversationRenderer?.notifyNoteChange();
      }

      if (isFirstLoad && vaultPath) {
        isFirstLoad = false;
        this.noteContextService?.loadImmediate(vaultPath);
      } else {
        this.noteContextService?.onActiveNoteChange(vaultPath);
      }
    };
    this.app.workspace.on('active-leaf-change', this.activeLeafHandler);

    // Fermeture GraphView
    this.graphViewClosedHandler = () => {
      this.conversationRenderer?.setGraphMode(false);
    };
    this.plugin.onGraphViewClosed = this.graphViewClosedHandler;

    // Replay M1 → délégué au ConversationTabRenderer
    this.plugin.onM1Activated = () => {
      this.conversationRenderer?.replayConceptLensToGraph();
    };

    // Refresh bandeau graphe quand mode change (M1/M2/M3)
    this.plugin.onWorkbenchGraphModeChanged = () => {
      this.conversationRenderer?.refreshGraphModeBanner();
    };

    // Fallback layout ready
    this.app.workspace.onLayoutReady(() => {
      if (!isFirstLoad) return;
      const initialView = findMarkdownView();
      if (initialView?.file) {
        isFirstLoad = false;
        const vaultPath = initialView.file.path;
        const fileName = initialView.file.basename;
        if (this.noteNameEl) {
          this.noteNameEl.textContent = `📄 ${fileName}`;
        }
        const mappingEntry = this.plugin.noteMapping.getByPath(vaultPath);
        this.currentNoteId = mappingEntry?.noteId;
        this.noteContextService?.loadImmediate(vaultPath);
      }
    });
  }

  async onClose(): Promise<void> {
    if (this.plugin.isGraphViewOpen) {
      this.plugin.onWorkbenchEvent?.({ type: 'reset' });
    }

    if (this.plugin.onGraphViewClosed === this.graphViewClosedHandler) {
      this.plugin.onGraphViewClosed = null;
    }
    this.graphViewClosedHandler = null;
    this.plugin.onM1Activated = null;
    this.plugin.onWorkbenchGraphModeChanged = null;

    if (this.activeLeafHandler) {
      this.app.workspace.off('active-leaf-change', this.activeLeafHandler);
      this.activeLeafHandler = null;
    }

    this.unsubscribeContext?.();
    this.unsubscribeContext = null;
    this.wsStateUnsubscribe?.();
    this.wsStateUnsubscribe = null;
    this.noteContextService?.destroy();
    this.noteContextService = null;

    // Détruire les renderers
    this.conversationRenderer?.destroy();
    this.conversationRenderer = null;
    this.reseauRenderer?.destroy();
    this.reseauRenderer = null;
    this.stimulerRenderer?.destroy();
    this.stimulerRenderer = null;
    this.evolutionRenderer?.destroy();
    this.evolutionRenderer = null;
    this.scopeContextRenderer?.destroy();
    this.scopeContextRenderer = null;

    this.currentNoteId = undefined;
  }

  /**
   * Appelé par reinitializeConnections() quand un nouveau apiClient est disponible.
   * Relance le chargement si le panneau était bloqué sur not-connected. (BUG-035)
   */
  onConnectionRestored(): void {
    this.noteContextService?.retryIfNotConnected();
  }

  // =========================================================
  // === API publique — interfaces préservées ===
  // =========================================================

  /**
   * Injecte le plan M3 dans l'onglet Conversation.
   * Bascule automatiquement sur l'onglet conversation.
   * @see US-012 EPIC-OBS-009
   */
  injectM3Plan(content: string): void {
    this.switchTab('conversation');
    this.conversationRenderer?.injectM3Plan(content);
  }

  /** Compat : renvoie le conteneur de l'onglet Réseau (ex-Suggestions). */
  getSuggestionsContainer(): HTMLElement {
    return this.tabContainers.reseau;
  }

  /** Compat : renvoie le conteneur de l'onglet Conversation (ex-Assistant). */
  getAssistantContainer(): HTMLElement {
    return this.tabContainers.conversation;
  }

  // =========================================================
  // === Onglets ===
  // =========================================================

  private renderHeader(container: HTMLElement): void {
    const header = container.createDiv({ cls: 'relinkia-panel-header' });
    const tabBar = header.createDiv({ cls: 'relinkia-tab-bar' });

    const tabs: TabId[] = ['conversation', 'reseau', 'stimuler', 'evolution', 'scope'];
    for (const tabId of tabs) {
      this.createTabButton(tabBar, tabId);
    }
  }

  private createTabButton(container: HTMLElement, tabId: TabId): void {
    // Libellé pilote i18n (TS-002) : clé = identifiant technique de l'onglet.
    const label = t(`panel.tab.${tabId}`);
    const button = container.createEl('button', {
      cls: `relinkia-tab-button ${tabId === this.activeTab ? 'is-active' : ''}`,
    });
    button.dataset.tab = tabId;
    button.createEl('span', { cls: 'relinkia-tab-label', text: label });
    const badge = button.createEl('span', { cls: 'relinkia-tab-badge relinkia-hidden' });
    this.badgeEls[tabId] = badge;
    button.addEventListener('click', () => this.switchTab(tabId));
    this.tabButtons[tabId] = button;
  }

  private renderTabContent(container: HTMLElement): void {
    const content = container.createDiv({ cls: 'relinkia-panel-content' });

    const tabs: TabId[] = ['conversation', 'reseau', 'stimuler', 'evolution', 'scope'];
    for (const tabId of tabs) {
      this.tabContainers[tabId] = content.createDiv({
        cls: `relinkia-tab-content ${tabId === this.activeTab ? 'is-active' : ''}`,
      });
      this.tabContainers[tabId].dataset.tab = tabId;
    }
  }

  private renderActiveTab(): void {
    const container = this.tabContainers[this.activeTab];
    if (!container) return;

    switch (this.activeTab) {
      case 'conversation':
        this.conversationRenderer?.render(container);
        break;
      case 'reseau':
        this.reseauRenderer?.render(container);
        break;
      case 'stimuler':
        this.stimulerRenderer?.render(container);
        break;
      case 'evolution':
        this.evolutionRenderer?.render(container);
        break;
      case 'scope':
        this.scopeContextRenderer?.render(container);
        break;
    }
  }

  private switchTab(tabId: TabId): void {
    if (tabId === this.activeTab) return;

    this.tabButtons[this.activeTab]?.removeClass('is-active');
    this.tabContainers[this.activeTab]?.removeClass('is-active');

    this.activeTab = tabId;
    this.tabButtons[tabId]?.addClass('is-active');
    this.tabContainers[tabId]?.addClass('is-active');

    // Rendre le renderer au premier switch sur cet onglet
    const container = this.tabContainers[tabId];
    if (container && container.childElementCount === 0) {
      switch (tabId) {
        case 'conversation':
          this.conversationRenderer?.render(container);
          break;
        case 'reseau':
          this.reseauRenderer?.render(container);
          break;
        case 'stimuler':
          this.stimulerRenderer?.render(container);
          break;
        case 'evolution':
          this.evolutionRenderer?.render(container);
          break;
        case 'scope':
          this.scopeContextRenderer?.render(container);
          break;
      }
    }

    // Sauvegarder pour la note actuelle via helper LRU
    this.saveNoteTab(this.currentNoteId, tabId);
  }

  private renderFooter(container: HTMLElement): void {
    const footer = container.createDiv({ cls: 'relinkia-panel-footer' });
    this.noteNameEl = footer.createEl('span', { cls: 'relinkia-active-note', text: '' });
  }

  // =========================================================
  // === Badges ===
  // =========================================================

  private _updateBadgeEl(tabId: TabId, count: number): void {
    const el = this.badgeEls[tabId];
    if (!el) return;
    if (count <= 0) {
      el.addClass('relinkia-hidden');
      el.textContent = '';
    } else {
      const cap = 99;
      el.textContent = count > cap ? `${cap}+` : String(count);
      el.removeClass('relinkia-hidden');
    }
  }

  private _refreshBadge(tabId: TabId): void {
    const current = this.badgeCounts[tabId] ?? 0;
    const next = Math.max(0, current - 1);
    this.badgeCounts[tabId] = next;
    this._updateBadgeEl(tabId, next);
  }

  private async _loadBadges(noteId: string): Promise<void> {
    const api = this.plugin.apiClient;
    if (!api) return;
    await Promise.all([this._loadConnectionsBadge(api, noteId), this._loadInsightsBadge(api)]);
  }

  private async _loadConnectionsBadge(api: RelinkiaApiClient, noteId: string): Promise<void> {
    try {
      const resp = await api.get<ConnectionCountResponse>(`notes/${noteId}/connections/count`);
      const count = resp.total ?? 0;
      this.badgeCounts.reseau = count;
      this._updateBadgeEl('reseau', count);
    } catch {
      /* silencieux — badge absent si erreur endpoint */
    }
  }

  private async _loadInsightsBadge(api: RelinkiaApiClient): Promise<void> {
    try {
      const resp = await api.get<InsightsCountResponse>('insights/count');
      const count = resp.count ?? 0;
      this.badgeCounts.evolution = count;
      this._updateBadgeEl('evolution', count);
    } catch {
      /* silencieux — badge absent si erreur endpoint */
    }
  }

  // =========================================================
  // === WS ===
  // =========================================================

  private subscribeToWsState(): void {
    const wsService = this.plugin.wsService;
    if (!wsService) return;

    this.wsStateUnsubscribe = wsService.onStateChange((state) => {
      this.reseauRenderer?.updateWsState(state);
    });

    this.reseauRenderer?.updateWsState(wsService.connectionState);
  }
}
