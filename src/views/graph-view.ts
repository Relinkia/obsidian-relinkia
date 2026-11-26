// Source: nouveau fichier — inspire de ai-panel-view.ts
// Derniere synchronisation: 2026-03-07

import { ItemView, MarkdownView, type WorkspaceLeaf } from 'obsidian';
import type RelinkiaPlugin from '../main';
import { t, type PlainKey } from '../i18n';
import { PixiGraphEngine } from '../graph/engine/pixi-graph-engine';
import { GraphFilterState } from '../graph/engine/graph-filter';
import { resolveObsidianColors } from '../graph/styles/graph-colors';
import type {
  GraphResponse,
  GraphNode,
  GraphEdge,
  GraphViewMode,
  GraphLayoutMode,
  GraphDisplayMode,
  ArgumentativeEdge,
  GraphAction,
  BisociationEdge,
  DuplicateEdge,
} from '../graph/types/graph-types';
import type { WorkbenchEvent } from '../main';
import type {
  ClusterMaturityComputedPayload,
  BisociationCreatedPayload,
  ConceptLensUpdatePayload,
  ConceptLensUpdatedPayload,
  DuplicateScanningPayload,
  DuplicatesDetectedPayload,
} from '../types/realtime';
import type { ConceptNode, InferredEdge } from '../graph/engine/graph-concept-lens-types'; // TS-007 EPIC-OBS-009
// GraphInteractionHandler supprimé — interactions intégrées dans PixiGraphEngine (TS-008 EPIC-046)
// GraphToolbar supprimé — module jamais instancié depuis IMP-017 (toolbar toujours null) — IMP-080
import { TreeLayoutEngine, type TreeLayoutResult } from '../graph/engine/tree-layout';
import { GraphRealtimeHandler } from '../graph/engine/graph-realtime';
import type {
  ForceGraphNode,
  ForceGraphLink,
  ArgumentativeForceLink,
} from '../graph/renderers/renderer-types';
import { ArgumentativeQualificationPopover } from '../graph/popover/argumentative-qualification-popover'; // US-002 EPIC-026
import { DuplicateActionPopover } from '../graph/popover/duplicate-action-popover'; // US-002 EPIC-OBS-009
import { ConceptSourcesPopover } from '../graph/popover/concept-sources-popover'; // US-007 EPIC-OBS-009
import type { ConceptSourceNote } from '../graph/popover/concept-sources-popover'; // US-007 EPIC-OBS-009
// Les concepts liés à une note sont désormais affichés directement dans le tooltip
// (enrichi dans PixiGraphEngine.renderNoteTooltip). L'ancien NoteConceptsPopover
// séparé a été supprimé (Option D — unification avec le système de tooltip existant).
import { FrameworkModal } from '../graph/modal/framework-modal'; // TS-005 EPIC-OBS-009
import { GraphConfigPanel } from '../graph/config-panel/graph-config-panel'; // IMP-012
import { WorkbenchModeOverlay } from '../graph/overlay/workbench-mode-overlay'; // IMP-017
import type {
  GraphForceParams,
  SectionAccordionState,
} from '../graph/config-panel/graph-config-panel'; // IMP-012
import type { AiProgressState } from '../services/import-progress-service'; // US-001 EPIC-066
import { reportRejection } from '../utils/report-rejection';

export const GRAPH_VIEW_TYPE = 'relinkia-graph';

/** Debounce du changement de note active (ms) */
export const ACTIVE_LEAF_DEBOUNCE_MS = 300;

/**
 * État persisté d'une session graphe dans data.json (clé graphSessions).
 * @see TS-006 EPIC-OBS-009
 */
export interface GraphSessionState {
  /** Mode graphe actif au moment de la sauvegarde */
  graphMode: 'M1' | 'M2' | 'M3';
  /** Filtre de type d'arête sémantique */
  edgeTypeFilter: string;
  /** Filtres nœuds */
  showNotes: boolean;
  showConcepts: boolean;
  showAISuggestions: boolean;
  showOrphans: boolean;
  /** Seuil de confiance */
  minConfidence: number;
  /** Timestamp de dernière sauvegarde (ISO string) */
  savedAt: string;
}

export class GraphView extends ItemView {
  private plugin: RelinkiaPlugin;
  private engine: PixiGraphEngine | null = null;
  private cssChangeHandler: (() => void) | null = null;
  private filterState: GraphFilterState | null = null;
  /** Overlay de sélection de mode M1/M2/M3 — IMP-017 */
  private overlay: WorkbenchModeOverlay | null = null;
  private originalNodes: GraphNode[] = [];
  private originalEdges: GraphEdge[] = [];

  /**
   * Snapshot du vault (notes + arêtes) capturé une seule fois à l'ouverture de la GraphView.
   * Utilisé pour reconstruire la lentille Notes en M1 sans dépendre de `originalNodes`
   * qui est vidé par `clearGraph()` à l'entrée en mode Conversation.
   */
  private vaultSnapshotNodes: GraphNode[] = [];
  private vaultSnapshotEdges: GraphEdge[] = [];

  /**
   * IDs des notes mentionnées dans la conversation IA active (alimenté par AIPanelView
   * via le bus Workbench, événement `workbench:notes-lens-update`).
   * Vidé à l'entrée/sortie de M1 et à chaque nouvelle conversation.
   */
  private conversationNoteIds: Set<string> = new Set();

  /**
   * Banner d'indicateur "Analyse des concepts en cours" affiché en M1 entre
   * la fin du texte LLM (text_done) et la fin de l'analyse concept_lens (stop).
   */
  private analysisBannerEl: HTMLElement | null = null;

  // Bandeau drip mode progressif — US-001 EPIC-066
  private dripModeBannerEl: HTMLElement | null = null;
  private dripModeUnsubscribe: (() => void) | null = null;

  // Mode local
  private viewMode: GraphViewMode = 'global';
  private localDepth = 1;
  private activeNoteId: string | null = null;
  private activeLeafHandler: (() => void) | null = null;
  private leafDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private graphContainer: HTMLElement | null = null;

  // Mode arbre
  private layoutMode: GraphLayoutMode = 'network';
  private treeLayout: TreeLayoutEngine = new TreeLayoutEngine();
  private treeResult: TreeLayoutResult | null = null;
  private collapsedNodes: Set<string> = new Set();

  // Temps reel
  private realtimeHandler: GraphRealtimeHandler | null = null;
  private isRealtimeReload = false;

  // Mode argumentatif — US-001 EPIC-026
  private displayMode: GraphDisplayMode = 'semantic';
  private argumentativeEdges: ArgumentativeForceLink[] = [];

  // Popover de validation — US-002 EPIC-026
  private qualificationPopover: ArgumentativeQualificationPopover | null = null;

  // Mode Workbench — TS-005 EPIC-032
  private workbenchMode: 'complete' | 'progressive' = 'complete';

  // Mode graphe Workbench M1/M2/M3 — TS-007 EPIC-037
  private currentWorkbenchGraphMode: 'M1' | 'M2' | 'M3' | null = null;

  // EntryContext banner — TS-007 EPIC-037
  private entryContextBannerEl: HTMLElement | null = null;

  // Handler WebSocket cluster-maturity — TS-007 EPIC-037
  private onClusterMaturityComputed: ((data: ClusterMaturityComputedPayload) => void) | null = null;

  // TS-001 EPIC-OBS-009 — Bisociations overlay
  private activeBisociationEdges: BisociationEdge[] = [];
  private onBisociationCreated: ((data: BisociationCreatedPayload) => void) | null = null;

  // TS-002 EPIC-OBS-009 — Lentille d'affichage M1
  private currentLens: 'notes' | 'concepts' = 'notes';
  private onConceptLensUpdate: ((data: ConceptLensUpdatePayload) => void) | null = null;
  /** true pendant un rendu de lentille — empêche les clics rapides parasites (RC-1). @see US-014 T1 */
  private _isLensRendering = false;

  // US-002 EPIC-OBS-009 — Doublons sémantiques overlay
  private activeDuplicateEdges: DuplicateEdge[] = [];
  private duplicatePopover: DuplicateActionPopover | null = null;
  private onDuplicatesScanning: ((data: DuplicateScanningPayload) => void) | null = null;
  private onDuplicatesDetected: ((data: DuplicatesDetectedPayload) => void) | null = null;

  // US-007 EPIC-OBS-009 — Notes-sources d'un concept (lentille Concepts)
  private conceptSourcesPopover: ConceptSourcesPopover | null = null;

  // TS-007 EPIC-OBS-009 — Store lentille Concepts (accumulation multi-échange)
  private conceptNodes: ConceptNode[] = [];
  private inferredEdges: InferredEdge[] = [];
  private conceptLensSessionId: string | null = null;
  /** true en mode M1 uniquement — active l'abonnement WS concept_lens:updated */
  private conceptLensWsEnabled = false;
  /** true pendant une transition de mode — ignore les événements WS entrants (RC-4) */
  private isModeSwitching = false;
  private onConceptLensUpdated: ((data: ConceptLensUpdatedPayload) => void) | null = null;

  // TS-006 EPIC-OBS-009 — Persistance session graphe
  private currentSessionKey: string | null = null;
  private persistDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly PERSIST_DEBOUNCE_MS = 2500;

  // Panneau résumé clusters maturité — US-001 EPIC-OBS-009
  private clusterSummaryEl: HTMLElement | null = null;

  // Bandeau transition M2→M1 — US-005 EPIC-OBS-009
  private transitionMessageEl: HTMLElement | null = null;
  private transitionMessageTimer: ReturnType<typeof setTimeout> | null = null;

  // Bandeau M3 actif — US-006 EPIC-OBS-009
  private m3BannerEl: HTMLElement | null = null;

  // ─── Panneau de configuration flottant (IMP-012) ──────────────
  private configPanel: GraphConfigPanel | null = null;
  private settingsBtn: HTMLElement | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: RelinkiaPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return GRAPH_VIEW_TYPE;
  }

  getDisplayText(): string {
    // Titre en sentence case (SPIKE-128 C18, glossaire § 2) ; les codes M1/M2/M3 restent affichés
    // tels quels (codes internes), la lentille est traduite (TS-006 EPIC-OBS-006).
    if (!this.currentWorkbenchGraphMode) return t('graph.view.title');
    if (this.currentWorkbenchGraphMode === 'M1') {
      const lens = t(this.currentLens === 'concepts' ? 'graph.concepts' : 'graph.notes');
      return t('graph.view.titleWithMode', { mode: `M1 · ${lens}` });
    }
    return t('graph.view.titleWithMode', { mode: this.currentWorkbenchGraphMode });
  }

  getIcon(): string {
    return 'network';
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('relinkia-graph-view');

    // Verifier la connexion
    if (!this.plugin.apiClient) {
      this.renderMessage(contentEl, t('graph.message.notConnected'));
      return;
    }

    // Indicateur de chargement
    this.renderMessage(contentEl, t('graph.message.loading'));

    try {
      const response = await this.loadGraphData();

      contentEl.empty();

      // CA8 : message vide si pas de donnees
      if (response.nodes.length === 0) {
        this.renderMessage(contentEl, t('graph.message.empty'));
        return;
      }

      // Creer le conteneur pour le canvas
      // position: relative portée par la règle CSS `.relinkia-graph-container` (TS-001 EPIC-OBS-006)
      this.graphContainer = contentEl.createDiv({ cls: 'relinkia-graph-container' });

      // Stocker les donnees originales pour le filtrage
      this.originalNodes = response.nodes;
      this.originalEdges = response.edges;

      // Snapshot du vault — préservé même quand clearGraph() vide originalNodes en M1.
      // Sert à reconstruire la lentille Notes (notes mentionnées dans la conversation).
      this.vaultSnapshotNodes = response.nodes;
      this.vaultSnapshotEdges = response.edges;

      // Initialiser le moteur graphe WebGL (TS-008 EPIC-046)
      const colors = resolveObsidianColors();
      this.engine = new PixiGraphEngine(this.graphContainer);
      await this.engine.init();
      if (!this.engine.isReady) return; // Guard ADR-036
      this.engine.setData(response.nodes, response.edges, colors);

      // Creer le filtre
      this.filterState = new GraphFilterState();

      // Overlay de sélection de mode M1/M2/M3 + lentille Notes/Concepts — IMP-017
      // Les autres contrôles (filtres, forces, doublons…) sont dans GraphConfigPanel (IMP-012).
      this.overlay = new WorkbenchModeOverlay(this.graphContainer, {
        onWorkbenchGraphModeChange: (mode) => this.handleWorkbenchGraphModeChangeFromToolbar(mode),
        onLensChange: (lens) => this.handleLensChange(lens),
      });

      // Initialiser le popover de validation argumentative — US-002 EPIC-026
      this.qualificationPopover = new ArgumentativeQualificationPopover(this.graphContainer);

      // Initialiser le popover de doublon sémantique — US-002 EPIC-OBS-009
      this.duplicatePopover = new DuplicateActionPopover(this.graphContainer);

      // Initialiser le popover de notes-sources concept — US-007 EPIC-OBS-009
      this.conceptSourcesPopover = new ConceptSourcesPopover(this.graphContainer);

      // Initialiser le panneau de configuration flottant — IMP-012
      await this.initConfigPanel();

      // Câbler les callbacks d'interaction sur PixiGraphEngine (TS-008 EPIC-046)
      // Les interactions (hover, drag, click, tooltip) sont intégrées nativement dans PixiGraphEngine.
      this.engine.setNodeClickCallback((node) => this.handleNodeClick(node));
      this.engine.setArgumentativeLinkClickCallback((link, cx, cy) =>
        this.handleArgumentativeLinkClick(link, cx, cy)
      );
      this.engine.setDuplicateLinkClickCallback((link, cx, cy) =>
        this.handleDuplicateEdgeClick(link, cx, cy)
      );
      this.engine.setCurrentLens(this.currentLens);

      // US-005 EPIC-026 — Appliquer la terminologie Toulmin si activée dans les settings
      if (this.plugin.settings.useToulminTerminology) {
        this.engine.setToulminTerminology(true);
      }

      // Ecouter les changements de theme
      this.cssChangeHandler = () => {
        const newColors = resolveObsidianColors();
        this.engine?.setColors(newColors);
      };
      this.app.workspace.on('css-change', this.cssChangeHandler);

      // Ecouter les changements de note active (pour mode local)
      this.activeLeafHandler = () => this.onActiveLeafChange();
      this.app.workspace.on('active-leaf-change', this.activeLeafHandler);

      // Ecouter les evenements WebSocket pour les mises a jour temps reel
      if (this.plugin.wsService) {
        this.realtimeHandler = new GraphRealtimeHandler(this.plugin.wsService, () =>
          this.handleRealtimeReload()
        );
        this.realtimeHandler.snapshotNodeIds(this.originalNodes);
        this.realtimeHandler.subscribe();

        // S'abonner au topic cluster-maturity:computed — TS-007 EPIC-037
        this.onClusterMaturityComputed = (data) => this.handleClusterMaturityComputed(data);
        this.plugin.wsService.on('cluster-maturity:computed', this.onClusterMaturityComputed);

        // IMP-041 T5 : bisociation:created / concept_lens:update jamais émis côté serveur — abonnements retirés (ZONE-WIRE-01)

        // S'abonner aux topics doublons sémantiques — US-002 EPIC-OBS-009
        this.onDuplicatesScanning = (data) => this.handleDuplicatesScanning(data);
        this.plugin.wsService.on('duplicates:scanning', this.onDuplicatesScanning);
        this.onDuplicatesDetected = (data) => this.handleDuplicatesDetected(data);
        this.plugin.wsService.on('duplicates:detected', this.onDuplicatesDetected);

        // IMP-041 T5 : concept_lens:updated jamais émis côté serveur — abonnement retiré (ZONE-WIRE-01)
      }

      // Charger les bisociations pending au démarrage — TS-001 EPIC-OBS-009
      void this.loadInitialBisociations();

      // Enregistrer le callback Workbench — TS-005 EPIC-032
      this.plugin.onWorkbenchEvent = (event) => this.handleWorkbenchEvent(event);

      // Marquer la GraphView comme ouverte — TS-008 EPIC-OBS-009
      // Doit être posé APRÈS l'enregistrement du callback (RC-1 : polling sur onWorkbenchEvent)
      this.plugin.isGraphViewOpen = true;

      // Lire le lastGraphMode depuis le serveur et initialiser le mode — TS-007 EPIC-037
      void this.initWorkbenchGraphMode();

      // Initialiser la clé de session et restaurer l'état graphe — TS-006 EPIC-OBS-009
      this.currentSessionKey = this.getSessionKey();
      await this.restoreGraphState();

      // S'abonner aux changements de progression pour le bandeau drip — US-001 EPIC-066
      this.dripModeUnsubscribe = this.plugin.importProgressService.onStateChange((state) =>
        this.handleDripModeState(state)
      );
      // Initialiser avec l'état courant
      this.handleDripModeState(this.plugin.importProgressService.getState());
    } catch (error: unknown) {
      contentEl.empty();
      const message = error instanceof Error ? error.message : t('common.unknownError');
      this.renderMessage(contentEl, t('graph.message.loadError', { message }));
    }
  }

  async onClose(): Promise<void> {
    // Notifier AIPanelView de la fermeture — TS-008 EPIC-OBS-009
    // Doit être fait EN PREMIER, avant de null-er le callback Workbench
    this.plugin.isGraphViewOpen = false;
    this.plugin.onGraphViewClosed?.();
    this.plugin.onGraphViewClosed = null;

    // Désenregistrer le callback Workbench — TS-005 EPIC-032
    this.plugin.onWorkbenchEvent = null;
    this.plugin.workbenchGraphMode = null; // BUG-007 — reset à la fermeture
    this.plugin.onWorkbenchGraphModeChanged?.(null); // notifie AIPanelView

    // Se désabonner du topic cluster-maturity:computed — TS-007 EPIC-037
    if (this.plugin.wsService && this.onClusterMaturityComputed) {
      this.plugin.wsService.off('cluster-maturity:computed', this.onClusterMaturityComputed);
      this.onClusterMaturityComputed = null;
    }

    // IMP-041 T5 : bisociation:created / concept_lens:update retirés — pas de désabonnement nécessaire
    this.activeBisociationEdges = [];
    this.currentLens = 'notes';

    // Se désabonner des topics doublons sémantiques — US-002 EPIC-OBS-009
    if (this.plugin.wsService && this.onDuplicatesScanning) {
      this.plugin.wsService.off('duplicates:scanning', this.onDuplicatesScanning);
      this.onDuplicatesScanning = null;
    }
    if (this.plugin.wsService && this.onDuplicatesDetected) {
      this.plugin.wsService.off('duplicates:detected', this.onDuplicatesDetected);
      this.onDuplicatesDetected = null;
    }
    this.activeDuplicateEdges = [];

    // IMP-041 T5 : concept_lens:updated retiré — pas de désabonnement nécessaire
    this.resetConceptLensData();
    this.conceptLensWsEnabled = false;

    // Annuler le debounce de persistance — TS-006 EPIC-OBS-009
    if (this.persistDebounceTimer !== null) {
      clearTimeout(this.persistDebounceTimer);
      this.persistDebounceTimer = null;
    }
    this.currentSessionKey = null;

    // Nettoyer le bandeau entryContext — TS-007 EPIC-037
    this.entryContextBannerEl?.remove();
    this.entryContextBannerEl = null;

    // Nettoyer le bandeau drip mode progressif — US-001 EPIC-066
    this.dripModeUnsubscribe?.();
    this.dripModeUnsubscribe = null;
    this.dripModeBannerEl?.remove();
    this.dripModeBannerEl = null;

    // Nettoyer le panneau résumé clusters — US-001 EPIC-OBS-009
    this.clearClusterSummary();

    // Nettoyage bandeau transition — US-005 EPIC-OBS-009
    if (this.transitionMessageTimer !== null) {
      clearTimeout(this.transitionMessageTimer);
      this.transitionMessageTimer = null;
    }
    this.transitionMessageEl?.remove();
    this.transitionMessageEl = null;

    // Nettoyage bandeau M3 actif — US-006 EPIC-OBS-009
    this.hideM3Banner();

    if (this.cssChangeHandler) {
      this.app.workspace.off('css-change', this.cssChangeHandler);
      this.cssChangeHandler = null;
    }
    if (this.activeLeafHandler) {
      this.app.workspace.off('active-leaf-change', this.activeLeafHandler);
      this.activeLeafHandler = null;
    }
    if (this.leafDebounceTimer) {
      clearTimeout(this.leafDebounceTimer);
      this.leafDebounceTimer = null;
    }
    this.realtimeHandler?.destroy();
    this.realtimeHandler = null;
    this.overlay?.destroy(); // IMP-017
    this.overlay = null;
    this.filterState = null;
    this.qualificationPopover?.destroy(); // US-002 EPIC-026
    this.qualificationPopover = null;
    this.duplicatePopover?.destroy(); // US-002 EPIC-OBS-009
    this.duplicatePopover = null;
    this.conceptSourcesPopover?.destroy(); // US-007 EPIC-OBS-009
    this.conceptSourcesPopover = null;
    // Cleanup banner d'analyse en cours
    this.analysisBannerEl?.remove();
    this.analysisBannerEl = null;
    // Cleanup panneau de configuration — IMP-012
    this.configPanel?.destroy();
    this.configPanel = null;
    this.settingsBtn?.remove();
    this.settingsBtn = null;
    this.engine?.destroy();
    this.engine = null;
    this.originalNodes = [];
    this.originalEdges = [];
    this.graphContainer = null;
    this.viewMode = 'global';
    this.activeNoteId = null;
    this.collapsedNodes.clear();
    this.treeResult = null;
    this.layoutMode = 'network';
    this.displayMode = 'semantic';
    this.argumentativeEdges = [];
    this.workbenchMode = 'complete';
    this.currentWorkbenchGraphMode = null;
    this.clusterSummaryEl = null; // US-001 EPIC-OBS-009
  }

  /** Accesseur pour les US suivantes (interactions, filtres) */
  getEngine(): PixiGraphEngine | null {
    return this.engine;
  }

  // ─── Mode handling ─────────────────────────────────────────

  private async handleModeChange(mode: GraphViewMode): Promise<void> {
    if (mode === this.viewMode) return;
    this.viewMode = mode;

    // Le mode arbre n'est dispo qu'en mode global
    if (mode === 'local' && this.layoutMode === 'tree') {
      this.layoutMode = 'network';
      this.collapsedNodes.clear();
      this.treeResult = null;
    }

    if (mode === 'local') {
      const noteId = this.resolveActiveNoteId();
      if (noteId) {
        this.activeNoteId = noteId;
        await this.reloadGraphData();
      } else {
        this.activeNoteId = null;
        this.clearGraph();
      }
    } else {
      this.activeNoteId = null;
      await this.reloadGraphData();
    }
  }

  private async handleDepthChange(depth: number): Promise<void> {
    if (depth === this.localDepth) return;
    this.localDepth = depth;
    if (this.viewMode === 'local' && this.activeNoteId) {
      await this.reloadGraphData();
    }
  }

  private handleLayoutChange(layout: GraphLayoutMode): void {
    if (layout === this.layoutMode) return;
    this.layoutMode = layout;

    if (layout === 'tree') {
      this.applyTreeLayout();
    } else {
      // Retour au reseau — restaurer les donnees completes
      this.collapsedNodes.clear();
      this.treeResult = null;
      if (this.engine) {
        this.engine.setExpandableNodes(new Set());
        this.engine.setCollapsedNodes(new Set());
      }
      this.applyFilters();
    }
  }

  /**
   * Bascule entre le mode sémantique et le mode argumentatif.
   *
   * Ordre d'exécution strict (REVIEW C6.6) :
   * 1. Mettre à jour l'état `displayMode`
   * 2. Mettre à jour l'overlay (WorkbenchModeOverlay)
   * 3. Appeler `handleDisplayModeChange` (routing)
   * 4. Dans `applyArgumentativeDisplay` : charger les données et rendre
   *
   * @see US-001 EPIC-026 CA1
   */
  private async handleDisplayModeChange(mode: GraphDisplayMode): Promise<void> {
    if (mode === this.displayMode) return;
    this.displayMode = mode;
    this.filterState?.setDisplayMode(mode);

    if (mode === 'argumentative') {
      await this.applyArgumentativeDisplay();
    } else {
      // Retour au mode sémantique — restaurer les données sémantiques
      this.engine?.setArgumentativeEdges([]);
      this.applyFilters();
    }
  }

  /**
   * Charge et affiche le graphe argumentatif Toulmin.
   *
   * Remplace temporairement les arêtes sémantiques par les arêtes Toulmin
   * dans le moteur de rendu. Les nœuds restent les mêmes (NoteGraphNode).
   *
   * @see US-001 EPIC-026 CA2 CA3 CA5 CA7
   */
  private async applyArgumentativeDisplay(): Promise<void> {
    if (!this.engine || !this.filterState || !this.plugin.apiClient) return;

    try {
      // Charger les données argumentatives depuis l'API
      const response = await this.plugin.apiClient.get<{
        nodes: GraphNode[];
        edges: ArgumentativeEdge[];
      }>('graph/argumentative');

      if (response.nodes.length === 0) {
        // Garder les nœuds sémantiques visibles mais sans arêtes
        const colors = resolveObsidianColors();
        this.engine.setData(this.originalNodes, [], colors);
        return;
      }

      // Convertir ArgumentativeEdge → ArgumentativeForceLink
      // R6 B1 fix: inclure id pour que le popover US-002 puisse appeler PATCH/DELETE
      this.argumentativeEdges = response.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        edgeType: 'argumentative' as const,
        argumentRole: e.argumentRole,
        confidence: e.confidence,
        context: e.context,
        createdBy: e.createdBy,
        category: 'note-note' as const,
      }));

      // Filtrer selon les rôles visibles et les nœuds visibles
      const visibleNodeIds = new Set(response.nodes.map((n) => n.id));
      const filteredEdges = this.filterState.filterArgumentativeEdges(
        this.argumentativeEdges,
        visibleNodeIds
      );

      // Alimenter le moteur avec les données argumentatives
      // Les arêtes ArgumentativeForceLink sont compatibles avec ForceGraphLink via l'index signature
      const colors = resolveObsidianColors();
      this.engine.setData(response.nodes, filteredEdges, colors);

      // Fournir les arêtes au moteur pour le hit-testing — CA5
      this.engine?.setArgumentativeEdges(filteredEdges);
    } catch (error: unknown) {
      console.error('Relinkia: erreur chargement graphe argumentatif', error);
    }
  }

  private applyTreeLayout(): void {
    if (!this.engine || !this.filterState) return;

    // Calculer le layout arbre
    this.treeResult = this.treeLayout.computeLayout(
      this.originalNodes,
      this.originalEdges,
      this.collapsedNodes
    );

    // Filtrer les noeuds/edges pour le mode arbre
    const showNotes = this.filterState.showNotes;
    const { nodes, edges } = this.treeLayout.filterForTree(
      this.originalNodes,
      this.originalEdges,
      showNotes,
      this.collapsedNodes,
      this.treeResult.positions
    );

    // Alimenter le moteur avec les donnees filtrees
    const colors = resolveObsidianColors();
    this.engine.setData(nodes, edges, colors);

    // Fixer les positions fx/fy des concepts
    for (const node of this.engine.getNodes()) {
      const pos = this.treeResult.positions.get(node.id);
      if (pos) {
        node.fx = pos.x;
        node.fy = pos.y;
        node.x = pos.x;
        node.y = pos.y;
      }
    }

    // Mettre a jour les options de rendu pour l'indicateur expand/collapse
    this.updateExpandableNodes();
    this.engine.updateQuadtree();
    this.engine.zoomToFit();
  }

  private updateExpandableNodes(): void {
    if (!this.engine || !this.treeResult) return;
    const expandable = new Set<string>();
    for (const [id, children] of this.treeResult.childrenMap) {
      if (children.length > 0) expandable.add(id);
    }
    this.engine.setExpandableNodes(expandable);
    this.engine.setCollapsedNodes(this.collapsedNodes);
  }

  private handleTreeNodeClick(nodeId: string): void {
    if (!this.treeResult) return;
    const children = this.treeResult.childrenMap.get(nodeId);
    if (!children || children.length === 0) return;

    // Toggle collapse
    if (this.collapsedNodes.has(nodeId)) {
      this.collapsedNodes.delete(nodeId);
    } else {
      this.collapsedNodes.add(nodeId);
    }

    this.applyTreeLayout();
  }

  private onActiveLeafChange(): void {
    if (this.viewMode !== 'local') return;

    if (this.leafDebounceTimer) {
      clearTimeout(this.leafDebounceTimer);
    }
    this.leafDebounceTimer = setTimeout(() => {
      this.leafDebounceTimer = null;
      this.handleActiveLeafDebounced().catch(
        reportRejection('erreur rechargement graphe sur changement de note active')
      );
    }, ACTIVE_LEAF_DEBOUNCE_MS);
  }

  private async handleActiveLeafDebounced(): Promise<void> {
    const noteId = this.resolveActiveNoteId();
    if (noteId === this.activeNoteId) return;
    this.activeNoteId = noteId;

    if (noteId) {
      await this.reloadGraphData();
    } else {
      this.clearGraph();
    }
  }

  private resolveActiveNoteId(): string | null {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!activeView?.file) return null;
    const vaultPath = activeView.file.path;
    const entry = this.plugin.noteMapping.getByPath(vaultPath);
    return entry?.noteId ?? null;
  }

  // ─── Data loading ──────────────────────────────────────────

  private async loadGraphData(): Promise<GraphResponse> {
    const client = this.plugin.apiClient;
    if (!client) {
      return { nodes: [], edges: [], meta: { totalNodes: 0, totalEdges: 0, truncated: false } };
    }

    if (this.viewMode === 'local' && this.activeNoteId) {
      return client.get<GraphResponse>(`graph/local/${this.activeNoteId}`, {
        depth: this.localDepth,
        includeConcepts: true,
      });
    }
    return client.get<GraphResponse>('graph/global', { limit: 500, includeConcepts: true });
  }

  private async reloadGraphData(): Promise<void> {
    if (!this.engine) return;

    try {
      const response = await this.loadGraphData();
      this.originalNodes = response.nodes;
      this.originalEdges = response.edges;

      const colors = resolveObsidianColors();
      this.engine.setData(response.nodes, response.edges, colors);

      // Appliquer les filtres courants sur les nouvelles donnees
      this.applyFilters();

      // Mettre a jour le snapshot apres rechargement manuel
      this.realtimeHandler?.snapshotNodeIds(this.originalNodes);
    } catch (error: unknown) {
      console.error('Relinkia: erreur rechargement graphe', error);
    }
  }

  private clearGraph(): void {
    if (!this.engine) return;
    const colors = resolveObsidianColors();
    this.engine.setData([], [], colors);
    this.originalNodes = [];
    this.originalEdges = [];
  }

  // ─── Filtering ─────────────────────────────────────────────

  private applyFilters(): void {
    if (!this.engine || !this.filterState) return;

    // En mode arbre, deleguer a applyTreeLayout
    if (this.layoutMode === 'tree') {
      this.applyTreeLayout();
      return;
    }

    // Determiner le centerNodeId pour l'exemption en mode local
    const centerNodeId = this.viewMode === 'local' ? (this.activeNoteId ?? undefined) : undefined;

    // 1. Filtrer les noeuds (avec exemption centre)
    const filteredNodes = this.filterState.filterNodes(this.originalNodes, centerNodeId);

    // 2. CA5 US-005 : enrichir avec les voisins directs si recherche active
    const query = this.filterState.searchQuery.trim().toLowerCase();
    if (query) {
      const matchingIds = new Set(filteredNodes.map((n) => n.id));
      const neighborIds = new Set<string>();

      for (const edge of this.originalEdges) {
        if (matchingIds.has(edge.source) && !matchingIds.has(edge.target)) {
          neighborIds.add(edge.target);
        }
        if (matchingIds.has(edge.target) && !matchingIds.has(edge.source)) {
          neighborIds.add(edge.source);
        }
      }

      for (const id of neighborIds) {
        const node = this.originalNodes.find((n) => n.id === id);
        if (node) filteredNodes.push(node);
      }
    }

    // 3. Filtrer les aretes
    const visibleNodeIds = new Set(filteredNodes.map((n) => n.id));
    const nodeMap = new Map(this.originalNodes.map((n) => [n.id, n]));
    const filteredEdges = this.filterState.filterEdges(this.originalEdges, visibleNodeIds, nodeMap);

    // 4. Re-alimenter le moteur
    const colors = resolveObsidianColors();
    if (this.isRealtimeReload) {
      this.engine.mergeData(filteredNodes, filteredEdges, colors);
    } else {
      this.engine.setData(filteredNodes, filteredEdges, colors);
    }

    // 5. Message vide si filtre temporel actif et aucune note visible — EPIC-069 US-001
    const hasDateFilter = this.filterState.dateFrom != null || this.filterState.dateTo != null;
    if (this.graphContainer) {
      const existing = this.graphContainer.querySelector('.relinkia-graph-empty-period');
      if (hasDateFilter && !filteredNodes.some((n) => n.type === 'note')) {
        if (!existing) {
          const msg = this.graphContainer.createDiv({ cls: 'relinkia-graph-empty-period' });
          msg.textContent = t('graph.period.empty');
        }
      } else {
        existing?.remove();
      }
    }

    // 6. PixiGraphEngine reconstruit sa neighborMap automatiquement dans setData/mergeData (TS-008)

    // 7. Planifier la persistance de l'état — TS-006 EPIC-OBS-009
    this.schedulePersistGraphState();
  }

  // ─── Temps reel ───────────────────────────────────────────

  private async handleRealtimeReload(): Promise<void> {
    if (!this.engine || !this.plugin.apiClient) return;

    try {
      const response = await this.loadGraphData();
      this.originalNodes = response.nodes;
      this.originalEdges = response.edges;

      // Utiliser mergeData pour preserver les positions
      this.isRealtimeReload = true;
      this.applyFilters();
      this.isRealtimeReload = false;

      // Detecter et animer les nouveaux noeuds
      if (this.realtimeHandler) {
        const newIds = this.realtimeHandler.markNewNodes(this.engine.getNodes());

        if (newIds.length > 0) {
          // Rechauffe la simulation pour repositionner (CA3)
          this.engine.reheatSimulation();

          // Animer le fade-in des nouveaux noeuds (CA1)
          this.realtimeHandler.animateFadeIn(
            newIds,
            (id) => this.engine?.getNodeMap().get(id),
            () => this.engine?.requestRedraw()
          );
        }

        // Mettre a jour le snapshot pour le prochain rechargement
        this.realtimeHandler.snapshotNodeIds(this.originalNodes);
      }

      // PixiGraphEngine reconstruit sa neighborMap automatiquement (TS-008)
    } catch (error: unknown) {
      console.error('Relinkia: erreur rechargement temps reel', error);
    }
  }

  // ─── Navigation ────────────────────────────────────────────

  private handleNodeClick(node: ForceGraphNode): void {
    // CA6 : en mode arbre, clic sur concept = expand/collapse
    if (this.layoutMode === 'tree' && node.type === 'concept') {
      this.handleTreeNodeClick(node.id);
      return;
    }

    // US-007 EPIC-OBS-009 — Clic sur concept en lentille Concepts (mode réseau) → popover sources
    if (node.type === 'concept' && this.currentLens === 'concepts' && this.layoutMode !== 'tree') {
      this.handleConceptClick(node);
      return;
    }

    // CA3 : seules les notes declenchent la navigation
    if (node.type !== 'note') return;

    // Resoudre le vault path via NoteMappingService
    const vaultPath = this.plugin.noteMapping.getByNoteId(node.id);

    if (!vaultPath) {
      // CA2 : note non trouvee dans le vault
      return;
    }

    // CA1 : ouvrir la note dans Obsidian
    void this.app.workspace.openLinkText(vaultPath, '', false);
  }

  /**
   * Ouvre le popover ConceptSourcesPopover pour un nœud concept en lentille Concepts.
   *
   * Les notes-sources sont dérivées des arêtes `concept_mention` dont la cible est ce concept.
   * La position canvas est calculée via `engine.graphToScreen(node.x, node.y)`.
   *
   * @see US-007 EPIC-OBS-009
   */
  private handleConceptClick(node: ForceGraphNode): void {
    // US-015 — Interactions uniquement en M1 (guard M2/M3)
    if (this.currentWorkbenchGraphMode !== 'M1') return;
    if (!this.conceptSourcesPopover || !this.engine) return;

    // Collecter les notes-sources depuis les arêtes concept_mention
    const links = this.engine.getLinks();
    const nodeMap = this.engine.getNodeMap();

    const sourceNotes: ConceptSourceNote[] = links
      .filter((l) => {
        if (l.edgeType !== 'concept_mention') return false;
        const tgtId = typeof l.target === 'object' ? (l.target as ForceGraphNode).id : l.target;
        return tgtId === node.id;
      })
      .map((l) => {
        const srcId = typeof l.source === 'object' ? (l.source as ForceGraphNode).id : l.source;
        const sourceNode = nodeMap.get(srcId);
        return {
          noteId: srcId,
          label: sourceNode?.label ?? srcId,
        };
      });

    // Convertir les coordonnées graphe → canvas
    const canvasPos = this.engine.graphToScreen(node.x ?? 0, node.y ?? 0);

    this.conceptSourcesPopover.open(
      node,
      sourceNotes,
      canvasPos.x,
      canvasPos.y,
      this.app,
      this.plugin.noteMapping
    );
  }

  /**
   * Ouvre le popover de validation/correction sur une arête argumentative cliquée.
   *
   * Implémente l'optimistic update (R7) :
   * 1. Supprime l'arête localement AVANT la réponse API (pre-removal)
   * 2. Rappelle applyArgumentativeDisplay() après succès (rechargement complet)
   * 3. En cas d'annulation (fermeture sans action) : restaure l'état précédent
   *
   * @see US-002 EPIC-026 CA1 CA2 CA3 CA4 CA5 R7
   */
  private handleArgumentativeLinkClick(
    link: ArgumentativeForceLink,
    canvasX: number,
    canvasY: number
  ): void {
    if (!this.qualificationPopover || !this.plugin.apiClient || !this.graphContainer) return;

    // R7 — Optimistic pre-removal : retirer l'arête localement immédiatement
    const previousEdges = [...this.argumentativeEdges];
    this.argumentativeEdges = this.argumentativeEdges.filter(
      (e) =>
        !(
          e.source === link.source &&
          e.target === link.target &&
          e.argumentRole === link.argumentRole
        )
    );

    // Mettre à jour le moteur de rendu sans rechargement API
    if (this.engine && this.filterState) {
      const visibleNodeIds = new Set(this.engine.getNodes().map((n) => n.id));
      const filteredEdges = this.filterState.filterArgumentativeEdges(
        this.argumentativeEdges,
        visibleNodeIds
      );
      const colors = resolveObsidianColors();
      this.engine.setData(this.engine.getNodes(), filteredEdges, colors);
      this.engine?.setArgumentativeEdges(filteredEdges);
    }

    let actionTaken = false;

    this.qualificationPopover.open(
      link,
      canvasX,
      canvasY,
      this.plugin.apiClient,
      (_action, _modifiedLink) => {
        actionTaken = true;
        // Après succès : rechargement complet depuis l'API
        void this.applyArgumentativeDisplay();
      }
    );

    // Rollback si le popover est fermé sans action (fermeture externe)
    // Observer la disparition du popover du DOM
    if (this.graphContainer) {
      const observer = new MutationObserver(() => {
        const popoverStillPresent = this.graphContainer?.querySelector(
          '.relinkia-argument-popover'
        );
        if (!popoverStillPresent) {
          observer.disconnect();
          if (!actionTaken) {
            // Rollback : restaurer l'état avant l'optimistic pre-removal
            this.argumentativeEdges = previousEdges;
            void this.applyArgumentativeDisplay();
          }
        }
      });
      observer.observe(this.graphContainer, { childList: true, subtree: true });
    }
  }

  // ─── Workbench (TS-005 EPIC-032) ───────────────────────────

  /**
   * Dispatcher principal des événements Workbench.
   * Appelé par RelinkiaPlugin.onWorkbenchEvent depuis AIPanelView.
   * Étendu avec 3 nouveaux types TS-007 EPIC-037.
   */
  private handleWorkbenchEvent(event: WorkbenchEvent): void {
    switch (event.type) {
      case 'rag_highlight':
        if (event.ragNodeIds) {
          this.applyWorkbenchHighlight(event.ragNodeIds);
        }
        break;
      case 'add_nodes':
        if (event.nodes && event.edges) {
          this.addWorkbenchNodes(event.nodes, event.edges);
        }
        break;
      case 'graph_action':
        if (event.actions) {
          for (const action of event.actions) {
            this.applyGraphAction(action);
          }
        }
        break;
      case 'clear_highlight':
        this.applyWorkbenchHighlight([]);
        break;
      case 'reset':
        this.resetWorkbench();
        break;
      // TS-007 EPIC-037 — Nouveaux types
      case 'workbench:open-from-note':
      case 'workbench:open-from-concept':
        if (event.entryContext) {
          void this.applyEntryContext(event.entryContext);
        }
        break;
      case 'workbench:transition':
        if (event.transitionType) {
          void this.applyWorkbenchTransition(event.transitionType, {
            sessionId: event.sessionId,
            frameType: event.frameType,
            sourceMode: event.sourceMode,
          });
        }
        break;
      case 'concept_lens':
        // BUG-008 — Données concept_lens reçues via SSE en M1
        if (event.conceptLensPayload) {
          // resetConceptLens=true : remplace le store (rechargement historique)
          if (event.resetConceptLens) {
            this.resetConceptLensData();
          }
          this.accumulateConceptLensData(event.conceptLensPayload);
        }
        break;
      case 'workbench:notes-lens-update':
        if (event.noteIds) {
          this.handleNotesLensUpdate(event.noteIds, event.resetNoteIds === true);
        }
        break;
      case 'workbench:analysis-pending':
        this.setAnalysisPending(event.analysisPending === true);
        break;
      case 'workbench:conversation-reset':
        this.handleConversationReset();
        break;
    }
  }

  /**
   * Réinitialise l'état "conversation" du graphe.
   * Appelé quand l'utilisateur clique "Nouvelle conversation" dans le panneau IA.
   * En M1 : vide le store concept-lens, les notes mentionnées, et le canvas.
   */
  private handleConversationReset(): void {
    // Clear banner d'analyse si présent
    this.setAnalysisPending(false);

    // Toujours clear le store concept-lens (pertinent quel que soit le mode courant —
    // on invalide le cache qui aurait pu être rempli depuis une M1 antérieure).
    this.resetConceptLensData();
    this.conversationNoteIds.clear();

    // En M1, vider aussi le canvas : plus de conversation = plus rien à afficher
    if (this.currentWorkbenchGraphMode === 'M1' && this.engine) {
      this.clearGraph();
    }
  }

  /**
   * Affiche ou masque le banner "Analyse des concepts en cours".
   * Visible uniquement en M1 ; ignoré dans les autres modes.
   */
  private setAnalysisPending(pending: boolean): void {
    if (!this.graphContainer) return;
    if (pending) {
      // Ne créer le banner qu'en M1 (sinon pas pertinent)
      if (this.currentWorkbenchGraphMode !== 'M1') return;
      if (this.analysisBannerEl) return; // déjà affiché
      const el = document.createElement('div');
      el.className = 'relinkia-analysis-banner';
      const spinner = document.createElement('span');
      spinner.className = 'relinkia-analysis-spinner';
      el.appendChild(spinner);
      const text = document.createElement('span');
      text.className = 'relinkia-analysis-banner-text';
      text.textContent = t('graph.banner.analysis');
      el.appendChild(text);
      this.graphContainer.appendChild(el);
      this.analysisBannerEl = el;
    } else {
      this.analysisBannerEl?.remove();
      this.analysisBannerEl = null;
    }
  }

  /** Affiche/masque le bandeau drip mode progressif. US-001 EPIC-066 */
  private handleDripModeState(state: AiProgressState): void {
    if (!this.graphContainer) return;
    if (state.phase === 'finalized' && state.payload.notesIndexed > 1000) {
      if (this.dripModeBannerEl) return; // déjà affiché
      const el = document.createElement('div');
      el.className = 'relinkia-drip-mode-banner';
      const icon = document.createElement('span');
      icon.textContent = '⏳ ';
      el.appendChild(icon);
      const text = document.createElement('span');
      text.textContent = t('graph.banner.drip');
      el.appendChild(text);
      this.graphContainer.appendChild(el);
      this.dripModeBannerEl = el;
    } else {
      this.dripModeBannerEl?.remove();
      this.dripModeBannerEl = null;
    }
  }

  /**
   * Met à jour la liste des notes mentionnées dans la conversation IA active.
   * Si la lentille Notes est active en M1, rerend immédiatement le graphe.
   */
  private handleNotesLensUpdate(noteIds: string[], reset: boolean): void {
    if (reset) {
      this.conversationNoteIds = new Set(noteIds);
    } else {
      for (const id of noteIds) this.conversationNoteIds.add(id);
    }
    // Rafraîchir l'affichage si on est déjà en M1 / lentille Notes
    if (this.currentWorkbenchGraphMode === 'M1' && this.currentLens === 'notes') {
      this.renderConversationNotesLens();
    }
  }

  /**
   * Construit et affiche la lentille Notes en M1 à partir des notes mentionnées
   * dans la conversation active. Filtre `vaultSnapshotNodes` sur `conversationNoteIds`,
   * et conserve uniquement les arêtes reliant deux notes du sous-ensemble.
   * Si aucune note n'est mentionnée, le graphe reste vide.
   */
  private renderConversationNotesLens(): void {
    if (!this.engine) return;
    const colors = resolveObsidianColors();

    if (this.conversationNoteIds.size === 0) {
      this.engine.setData([], [], colors);
      return;
    }

    const ids = this.conversationNoteIds;
    const filteredNodes = this.vaultSnapshotNodes.filter((n) => ids.has(n.id));
    const filteredEdges = this.vaultSnapshotEdges.filter(
      (e) => ids.has(e.source) && ids.has(e.target)
    );
    this.engine.setData(filteredNodes, filteredEdges, colors);
  }

  /**
   * Gère le basculement entre mode complet filtré et mode construction progressive.
   * En mode progressif, efface le graphe pour démarrer vide.
   */
  private handleWorkbenchModeChange(mode: 'complete' | 'progressive'): void {
    if (mode === this.workbenchMode) return;
    this.workbenchMode = mode;

    if (mode === 'progressive') {
      this.clearGraph();
    }
  }

  /**
   * Surligne les nœuds RAG dans le graphe (mode complet filtré).
   * Les autres nœuds sont atténués via la propriété `highlightNodes` du moteur.
   *
   * @param ragNodeIds - IDs des nœuds à surligner. Tableau vide = reset.
   */
  applyWorkbenchHighlight(ragNodeIds: string[]): void {
    if (!this.engine) return;
    // En M1 (Conversation), le highlight RAG n'a pas de sens : la lentille Concepts
    // utilise des IDs de concepts (pas de notes), et la lentille Notes affiche déjà
    // un sous-ensemble filtré par la conversation. Le highlight RAG dimmerait le graphe
    // sans bénéfice. On ignore en M1.
    if (this.currentWorkbenchGraphMode === 'M1') {
      this.engine.setHighlightNodes(new Set());
      this.engine.setIsHoverActive(false);
      this.engine.requestRedraw();
      return;
    }
    this.engine.setHighlightNodes(new Set(ragNodeIds));
    this.engine.setIsHoverActive(ragNodeIds.length > 0);
    this.engine.requestRedraw();
  }

  /**
   * Ajoute des nœuds et arêtes au graphe de manière incrémentale (mode construction progressive).
   * Utilise `mergeData()` pour préserver les positions des nœuds existants.
   * Appelle `reheatSimulation()` pour repositionner les nouveaux nœuds.
   *
   * @param nodes - Nœuds à ajouter ou fusionner
   * @param edges - Arêtes à ajouter ou fusionner
   */
  addWorkbenchNodes(nodes: GraphNode[], edges: GraphEdge[]): void {
    if (!this.engine) return;
    const colors = resolveObsidianColors();
    this.engine.mergeData(nodes, edges, colors);
    this.engine.reheatSimulation();
  }

  /**
   * Applique une action graphe individuelle reçue depuis le serveur.
   *
   * @param action - Action à appliquer (highlight, dim, focus, filter_edges)
   */
  applyGraphAction(action: GraphAction): void {
    if (!this.engine) return;
    switch (action.type) {
      case 'highlight':
        this.engine.setHighlightNodes(new Set(action.nodeIds ?? []));
        this.engine.setIsHoverActive((action.nodeIds?.length ?? 0) > 0);
        break;
      case 'dim':
        // Dim est l'inverse du highlight : surligner tous sauf ceux listés
        // Pour le MVP, on réutilise highlightNodes avec les nœuds non-dim
        if (action.nodeIds && action.nodeIds.length > 0) {
          const dimSet = new Set(action.nodeIds);
          const allIds = this.engine
            .getNodes()
            .map((n) => n.id)
            .filter((id) => !dimSet.has(id));
          this.engine.setHighlightNodes(new Set(allIds));
          this.engine.setIsHoverActive(true);
        }
        break;
      case 'focus':
        if (action.nodeId) {
          this.engine.setCenterNode(action.nodeId);
        }
        break;
      case 'filter_edges':
        // Pour le MVP : pas d'implémentation de filtre d'arêtes par type dans GraphEngine
        // Le filtre existant passe par GraphFilterState — extension future
        break;
    }
    this.engine.requestRedraw();
  }

  /**
   * Remet le graphe à l'état Workbench initial :
   * - Vide le highlight
   * - Remet le mode en 'complete'
   * - Redessine
   */
  resetWorkbench(): void {
    if (!this.engine) return;
    this.engine.setHighlightNodes(new Set());
    this.engine.setIsHoverActive(false);
    this.engine.setCenterNode(null);
    this.workbenchMode = 'complete';
    this.engine.requestRedraw();
  }

  // ─── TS-007 EPIC-037 : Parité Obsidian ─────────────────────

  /**
   * Initialise le mode graphe Workbench depuis le lastGraphMode du serveur.
   * Appelé dans onOpen() après le chargement du graphe.
   * Si lastGraphMode est null → M2 par défaut.
   *
   * @see TS-007 EPIC-037 T3
   */
  private async initWorkbenchGraphMode(): Promise<void> {
    if (!this.plugin.apiClient) return;
    try {
      const profile = await this.plugin.apiClient.get<{
        preferences?: { lastGraphMode?: 'M1' | 'M2' | 'M3' | null };
      }>('users/me');
      // M3 est masqué dans l'UI : si la préférence est M3, retomber sur M2
      const savedMode = profile.preferences?.lastGraphMode ?? 'M2';
      const lastGraphMode = savedMode === 'M3' ? 'M2' : savedMode;
      // BUG-006 Guard RC : si l'utilisateur a déjà cliqué un mode, ne pas écraser son choix
      if (this.currentWorkbenchGraphMode === null) {
        // Note : applyWorkbenchMode('M1') vide déjà le graphe via clearGraph()
        this.applyWorkbenchMode(lastGraphMode);
      }
    } catch {
      // En cas d'erreur API, démarrer en M2 par défaut (seulement si pas encore défini)
      if (this.currentWorkbenchGraphMode === null) {
        this.applyWorkbenchMode('M2');
      }
    }
  }

  /**
   * Applique le mode graphe Workbench M1/M2/M3 localement.
   * Met à jour le state interne et l'overlay sans appeler l'API.
   * (L'appel PATCH est réservé à updateLastGraphMode, appelé lors de transitions manuelles)
   * Ignore si le mode est déjà actif.
   *
   * @see TS-007 EPIC-037 T3
   */
  private applyWorkbenchMode(mode: 'M1' | 'M2' | 'M3'): void {
    if (this.currentWorkbenchGraphMode === mode) return;

    // US-015 — Fermer les popovers lentille Concepts AVANT toute transition
    // (doit être avant isModeSwitching = true pour que RC-3 ne bloque pas la fermeture)
    this.closeAllConceptLensPopovers();

    // US-014 T4 — Retour lentille Notes synchrone si M1/Concepts → M2 ou M3
    // Doit être AVANT isModeSwitching pour que renderNotesLens() s'exécute proprement
    if (this.currentWorkbenchGraphMode === 'M1' && this.currentLens === 'concepts') {
      if (mode === 'M2' || mode === 'M3') {
        this.currentLens = 'notes';
        this.overlay?.setLens('notes');
        this.overlay?.setLensDisabled(false);
        this._isLensRendering = false;
        this.engine?.renderNotesLens();
        this.engine?.setCurrentLens('notes');
      }
    }

    // TS-007 EPIC-OBS-009 — Gestion du store concept-lens par transition de mode
    // RC-4 : poser le flag isModeSwitching AVANT tout await (opération synchrone)
    this.isModeSwitching = true;

    const previousMode = this.currentWorkbenchGraphMode;

    // M1 → M2 ou M1 → M3 : reset du store + désactivation WS (synchrone, avant tout await)
    if (previousMode === 'M1' && (mode === 'M2' || mode === 'M3')) {
      this.resetConceptLensData();
      this.conceptLensWsEnabled = false;
    }

    // M2 → M1 ou M3 → M1 : reset du store + réactivation WS (nouvelle session M1)
    // Auto-switch vers la lentille Concepts : le panneau IA envoie toujours lensMode='concepts'
    // en M1 (ai-panel-view.ts), le graphe doit donc être prêt à recevoir les données SSE.
    if ((previousMode === 'M2' || previousMode === 'M3') && mode === 'M1') {
      this.resetConceptLensData();
      this.conceptLensWsEnabled = true;
      this.currentLens = 'concepts';
      this.overlay?.setLens('concepts');
      this.engine?.setCurrentLens('concepts');
    }

    // M2 → M3 ou M3 → M2 : reset si des données M1 persistaient (par sécurité)
    if ((previousMode === 'M2' && mode === 'M3') || (previousMode === 'M3' && mode === 'M2')) {
      this.resetConceptLensData();
      this.conceptLensWsEnabled = false;
    }

    // Activation initiale du WS M1 (première entrée en M1 depuis null)
    if (previousMode === null && mode === 'M1') {
      this.conceptLensWsEnabled = true;
      this.currentLens = 'concepts';
      this.overlay?.setLens('concepts');
      this.engine?.setCurrentLens('concepts');
    }

    // Entrée en M1 (Conversation) : le graphe doit être vide tant qu'une conversation
    // n'a pas alimenté le store concept-lens. Évite d'afficher le snapshot du vault
    // à l'ouverture ou après une restauration de session quand aucune conversation
    // active n'existe encore.
    if (mode === 'M1' && previousMode !== 'M1') {
      this.clearGraph();
      // Reset des notes mentionnées : la liste sera repeuplée par AIPanelView (replayNotesLensToGraph)
      // si une conversation est déjà chargée, ou au prochain message.
      this.conversationNoteIds.clear();
    }

    // Sortie de M1 : libérer le cache de notes mentionnées (la lentille n'est valable qu'en M1)
    if (previousMode === 'M1' && mode !== 'M1') {
      this.conversationNoteIds.clear();
      // Le banner "Analyse en cours" n'est valable qu'en M1
      this.setAnalysisPending(false);
    }

    // TS-005 EPIC-OBS-009 — Libérer le cadre analytique en quittant M3
    if (this.currentWorkbenchGraphMode === 'M3' && mode !== 'M3') {
      this.engine?.clearFramework();
      this.engine?.clearM3Selection();
    }
    this.currentWorkbenchGraphMode = mode;
    this.plugin.workbenchGraphMode = mode; // BUG-007 — sync hub central pour AIPanelView
    this.plugin.onWorkbenchGraphModeChanged?.(mode); // notifie AIPanelView pour rafraîchir le bandeau
    this.overlay?.setWorkbenchGraphMode(mode);
    this.leaf.updateHeader?.(); // Rafraîchit le titre de l'onglet (M1/M2/M3)
    // Planifier la persistance du nouveau mode — TS-006 EPIC-OBS-009
    this.schedulePersistGraphState();

    // RC-4 : lever le flag après que la transition est effective
    this.isModeSwitching = false;
  }

  /**
   * Persiste le lastGraphMode côté serveur via PATCH /api/users/me/preferences.
   * Appelée UNIQUEMENT lors des transitions manuelles (overlay M1/M2/M3).
   * JAMAIS appelée lors d'ouvertures via entryContext (M2 temporaire).
   *
   * @see TS-007 EPIC-037 T3
   */
  private async updateLastGraphMode(mode: 'M1' | 'M2' | 'M3'): Promise<void> {
    if (!this.plugin.apiClient) return;
    try {
      await this.plugin.apiClient.patch('users/me/preferences', { lastGraphMode: mode });
    } catch {
      console.error('Relinkia: erreur mise à jour lastGraphMode', mode);
    }
  }

  /**
   * Applique un contexte d'entrée (ouverture depuis une note ou un concept).
   * Centre le graphe sur la source, surligne les voisins, affiche le bandeau.
   * NE modifie PAS lastGraphMode (M2 temporaire).
   *
   * @see TS-007 EPIC-037 T2
   */
  private async applyEntryContext(ctx: {
    type: 'note' | 'concept';
    sourceId: string;
    sourceTitle: string;
    highlightedNoteIds: string[];
  }): Promise<void> {
    if (!this.engine) return;

    // Vérifier que le nœud source est bien présent dans le graphe courant.
    // Cas où il est absent : filtré par minConfidence, showConcepts=false,
    // orphans masqués, ou le concept n'est tout simplement pas dans le vault graph.
    const nodeExistsInGraph =
      !!this.originalNodes.find((n) => n.id === ctx.sourceId) ||
      !!this.engine.getNodeMap().get(ctx.sourceId);

    if (!nodeExistsInGraph) {
      // Feedback utilisateur : le concept n'est pas affichable dans le graphe actuel
      this.renderEntryContextBanner(
        t('graph.entry.notVisible', { title: ctx.sourceTitle }),
        /* warning */ true
      );
      return;
    }

    // Centrer le graphe sur la source + dessiner le halo
    this.engine.setCenterNode(ctx.sourceId);

    // Surligner les voisins (le guard M1 ignore ; en M2/M3 ça highlight)
    this.applyWorkbenchHighlight([ctx.sourceId, ...ctx.highlightedNoteIds]);

    // Zoomer le viewport sur le nœud pour qu'il soit visible à l'écran
    this.engine.zoomToNode(ctx.sourceId);

    // Créer ou mettre à jour le bandeau entryContext
    this.renderEntryContextBanner(ctx.sourceTitle);

    // NE PAS appeler updateLastGraphMode — M2 temporaire
  }

  /**
   * Affiche un bandeau "Ouvert depuis : [Titre]" dans le graphContainer.
   * Remplace le bandeau existant si déjà présent.
   *
   * @see TS-007 EPIC-037 T2
   */
  private renderEntryContextBanner(sourceTitle: string, warning = false): void {
    if (!this.graphContainer) return;
    this.entryContextBannerEl?.remove();

    const banner = document.createElement('div');
    banner.className = 'relinkia-entry-context-banner';
    if (warning) banner.classList.add('relinkia-entry-context-banner--warning');

    const label = document.createElement('span');
    label.className = 'relinkia-entry-context-banner-label';
    label.textContent = t(warning ? 'graph.entry.warning' : 'graph.entry.openedFrom');
    banner.appendChild(label);

    const title = document.createElement('span');
    title.className = 'relinkia-entry-context-banner-title';
    title.textContent = sourceTitle || t('graph.entry.selected');
    banner.appendChild(title);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'relinkia-entry-context-banner-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('common.close'));
    closeBtn.title = t('common.close');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      banner.remove();
      this.entryContextBannerEl = null;
    });
    banner.appendChild(closeBtn);

    this.graphContainer.appendChild(banner);
    this.entryContextBannerEl = banner;
  }

  /**
   * Applique une transition entre modes M1/M2/M3 via l'API backend.
   * Appelle POST /api/graph/workbench/transition (TS-003).
   *
   * @see TS-007 EPIC-037 T2
   */
  private async applyWorkbenchTransition(
    transitionType: 'snapshot' | 'expand' | 'frame' | 'unframe',
    opts: { sessionId?: string; frameType?: string; sourceMode?: 'M1' | 'M2' }
  ): Promise<void> {
    if (!this.plugin.apiClient) return;
    try {
      const result = await this.plugin.apiClient.post<
        | { retainedNoteIds: string[] }
        | { notes: unknown[] }
        | { scoredNoteIds: string[] }
        | { restoredMode: string }
      >('graph/workbench/transition', {
        transitionType,
        ...opts,
      });
      // Mettre à jour le mode local selon le type de transition
      const modeMap: Record<string, 'M1' | 'M2' | 'M3'> = {
        snapshot: 'M1',
        expand: 'M2',
        frame: 'M3',
        unframe: opts.sourceMode ?? 'M2',
      };
      const newMode = modeMap[transitionType];
      if (newMode) {
        this.applyWorkbenchMode(newMode);
      }
      // Afficher le bandeau pour la transition M2→M1 — US-005 EPIC-OBS-009
      if (transitionType === 'snapshot' && 'retainedNoteIds' in result) {
        const selectedCount = result.retainedNoteIds.length;
        const totalCount = this.originalNodes.filter((n) => n.type === 'note').length;
        this.showTransitionMessage(selectedCount, totalCount);
      }
      // Afficher / masquer le bandeau M3 actif — US-006 EPIC-OBS-009
      if (transitionType === 'frame') {
        this.showM3Banner(opts.frameType);
      } else if (transitionType === 'unframe') {
        this.hideM3Banner();
      }
    } catch (error) {
      console.error('Relinkia: erreur transition Workbench', transitionType, error);
    }
  }

  /**
   * Handler pour les transitions M1/M2/M3 déclenchées depuis WorkbenchModeOverlay.
   * Applique le mode ET met à jour le lastGraphMode (transition manuelle).
   * Efface le bandeau entryContext si présent.
   *
   * @see TS-007 EPIC-037 T3 T6
   */
  private handleWorkbenchGraphModeChangeFromToolbar(mode: 'M1' | 'M2' | 'M3'): void {
    this.applyWorkbenchMode(mode);
    void this.updateLastGraphMode(mode);
    // Effacer le bandeau entryContext lors d'une transition manuelle
    this.entryContextBannerEl?.remove();
    this.entryContextBannerEl = null;
    // Masquer le bandeau M3 lors d'une transition manuelle — US-006 EPIC-OBS-009
    this.hideM3Banner();

    // BUG-006 — Rechargement des données graphe selon le mode sélectionné
    if (mode === 'M1') {
      // M1 Conversation : graphe vide, puis replay du cache concept-lens si disponible
      this.clearGraph();
      // Notifier AIPanelView pour rejouer le cache concept-lens (conversation déjà chargée)
      this.plugin.onM1Activated?.();
    } else if (mode === 'M2') {
      // M2 Vault : rechargement complet depuis l'API
      void this.reloadGraphData();
    } else {
      // M3 Analytique : rechargement puis ouverture du sélecteur de cadre analytique
      void this.reloadGraphData().then(() => {
        if (this.engine) this.handleOpenFramework();
      });
    }
  }

  /**
   * Ouvre le FrameworkModal pour la configuration du cadre analytique M3.
   * Appelé depuis WorkbenchModeOverlay (CA1 US-011)
   * et lors de la transition vers M3 depuis handleWorkbenchGraphModeChangeFromToolbar.
   *
   * @see US-011 EPIC-OBS-009 CA1 CA2 CA3
   */
  private handleOpenFramework(): void {
    if (!this.engine) return;
    const modal = new FrameworkModal(
      this.app,
      this.engine,
      (positions) => {
        this.engine?.applyFramework(positions);
      },
      // IMP-058 (part 3) : presets servis par le catalogue unifié (GET /api/ai/frameworks).
      this.plugin.apiClient ?? undefined
    );
    modal.open();
  }

  /**
   * Déclenche le diagnostic de maturité des clusters.
   * Appelle POST /api/graph/cluster-maturity.
   * - Mode sync : applique les badges directement depuis la réponse
   * - Mode async (retour { jobId }) : les badges arrivent via WebSocket cluster-maturity:computed
   *
   * @see TS-007 EPIC-037 T6
   */
  async triggerClusterMaturityDiagnosis(): Promise<void> {
    if (!this.plugin.apiClient || !this.engine) return;
    try {
      const result = await this.plugin.apiClient.post<
        | { clusters: Array<{ nodeIds: string[]; badge: 'mature' | 'in_progress' | 'immature' }> }
        | { jobId: string }
      >('graph/cluster-maturity');

      // Mode sync : réponse immédiate avec clusters
      if ('clusters' in result && result.clusters) {
        this.engine.setClusterBadges(result.clusters);
        this.renderClusterSummary(result.clusters); // US-001 EPIC-OBS-009
      }
      // Mode async : les badges arriveront via WebSocket cluster-maturity:computed
    } catch (error) {
      console.error('Relinkia: erreur diagnostic maturité', error);
    }
  }

  /**
   * Handler WebSocket pour le topic cluster-maturity:computed.
   * Applique les badges reçus sur le moteur de rendu et met à jour le panneau résumé.
   *
   * @see TS-007 EPIC-037 T6
   * @see US-001 EPIC-OBS-009
   */
  private handleClusterMaturityComputed(data: ClusterMaturityComputedPayload): void {
    if (!this.engine) return;
    this.engine.setClusterBadges(data.clusters);
    this.renderClusterSummary(data.clusters); // US-001 EPIC-OBS-009
  }

  // ─── Bisociations overlay (TS-001 EPIC-OBS-009) ───────────

  /**
   * Handler WebSocket pour le topic bisociation:created.
   * Accumule et affiche la nouvelle bisociation dans le graphe.
   *
   * @see TS-001 EPIC-OBS-009
   */
  private handleBisociationCreated(data: BisociationCreatedPayload): void {
    // Éviter les doublons (même bisociationId)
    const alreadyExists = this.activeBisociationEdges.some(
      (e) => e.bisociationId === data.bisociation.bisociationId
    );
    if (alreadyExists) return;
    this.activeBisociationEdges.push(data.bisociation);
    this.applyBisociationOverlay();
  }

  /**
   * Charge les bisociations pending depuis l'API au démarrage.
   * Remplace l'accumulateur courant par la liste serveur.
   *
   * @see TS-001 EPIC-OBS-009
   */
  private async loadInitialBisociations(): Promise<void> {
    if (!this.plugin.apiClient) return;
    try {
      const response = await this.plugin.apiClient.get<BisociationEdge[]>('graph/bisociations');
      this.activeBisociationEdges = response.filter((e) => e.status === 'pending');
      this.applyBisociationOverlay();
    } catch (error) {
      console.error('Relinkia: erreur chargement bisociations', error);
    }
  }

  /**
   * Transmet les bisociations actives au GraphEngine pour le rendu.
   *
   * @see TS-001 EPIC-OBS-009
   */
  private applyBisociationOverlay(): void {
    if (!this.engine) return;
    this.engine.setBisociationLinks(this.activeBisociationEdges);
  }

  // ─── Persistance session graphe (TS-006 EPIC-OBS-009) ─────

  /**
   * Retourne la clé de session utilisée pour indexer dans graphSessions.
   * Pour le MVP : clé unique par email utilisateur.
   * @see TS-006 EPIC-OBS-009
   */
  private getSessionKey(): string {
    return `graph_${this.plugin.settings.userEmail ?? 'default'}`;
  }

  /**
   * Planifie une persistance de l'état graphe avec debounce de 2,5 secondes.
   * @see TS-006 EPIC-OBS-009
   */
  private schedulePersistGraphState(): void {
    if (this.persistDebounceTimer !== null) {
      clearTimeout(this.persistDebounceTimer);
    }
    this.persistDebounceTimer = setTimeout(() => {
      this.persistDebounceTimer = null;
      void this.persistGraphState();
    }, GraphView.PERSIST_DEBOUNCE_MS);
  }

  /**
   * Sérialise l'état graphe courant dans data.json sous la clé graphSessions.
   * Utilise serializedDataWrite pour éviter les race conditions.
   * @see TS-006 EPIC-OBS-009
   */
  private async persistGraphState(): Promise<void> {
    if (!this.currentSessionKey || !this.filterState) return;
    try {
      const state: GraphSessionState = {
        graphMode: this.currentWorkbenchGraphMode ?? 'M2',
        edgeTypeFilter: this.filterState.edgeTypeFilter,
        showNotes: this.filterState.showNotes,
        showConcepts: this.filterState.showConcepts,
        showAISuggestions: this.filterState.showAISuggestions,
        showOrphans: this.filterState.showOrphans,
        minConfidence: this.filterState.minConfidence,
        savedAt: new Date().toISOString(),
      };

      const sessionKey = this.currentSessionKey;
      await this.plugin.serializedDataWrite((data) => {
        const sessions =
          (data['graphSessions'] as Record<string, GraphSessionState> | undefined) ?? {};
        sessions[sessionKey] = state;

        // Limiter à 20 sessions pour éviter la croissance illimitée de data.json
        const keys = Object.keys(sessions);
        if (keys.length > 20) {
          const sortedKeys = keys.sort((a, b) => {
            const aDate = sessions[a]?.savedAt ?? '';
            const bDate = sessions[b]?.savedAt ?? '';
            return aDate.localeCompare(bDate);
          });
          const oldest = sortedKeys[0];
          if (oldest) {
            delete sessions[oldest];
          }
        }
        data['graphSessions'] = sessions;
      });
    } catch (err) {
      console.warn("Relinkia: impossible de persister l'état graphe", err);
    }
  }

  /**
   * Restaure l'état graphe depuis data.json lors de l'ouverture de la vue.
   * Fallback gracieux si aucune session n'est trouvée.
   * @see TS-006 EPIC-OBS-009
   */
  private async restoreGraphState(): Promise<void> {
    if (!this.currentSessionKey) return;
    try {
      const data = ((await this.plugin.loadData()) as Record<string, unknown> | null) ?? {};
      const sessions = data['graphSessions'] as Record<string, GraphSessionState> | undefined;
      if (!sessions) return;

      const saved = sessions[this.currentSessionKey];
      if (!saved) return;

      // Restaurer le mode graphe
      if (saved.graphMode && this.currentWorkbenchGraphMode !== saved.graphMode) {
        this.applyWorkbenchMode(saved.graphMode);
      }

      // Restaurer les filtres
      if (this.filterState) {
        this.filterState.showNotes = saved.showNotes ?? true;
        this.filterState.showConcepts = saved.showConcepts ?? true;
        this.filterState.showAISuggestions = saved.showAISuggestions ?? true;
        this.filterState.showOrphans = saved.showOrphans ?? true;
        this.filterState.minConfidence = saved.minConfidence ?? 0.5;
        if (saved.edgeTypeFilter) {
          this.filterState.edgeTypeFilter = saved.edgeTypeFilter as
            | 'all'
            | 'tension'
            | 'elaboration'
            | 'source';
        }
      }

      this.applyFilters();
      this.showRestoredIndicator();
    } catch (err) {
      // Fallback gracieux — aucune erreur visible pour l'utilisateur
      console.warn("Relinkia: impossible de restaurer l'état graphe", err);
    }
  }

  /**
   * Affiche un bandeau temporaire "Session restaurée" pendant 3 secondes.
   * @see TS-006 EPIC-OBS-009, CA3 US-013
   */
  private showRestoredIndicator(): void {
    if (!this.graphContainer) return;
    const el = document.createElement('div');
    el.className = 'relinkia-temp-banner relinkia-restored-indicator';
    el.textContent = t('graph.session.restored');
    this.graphContainer.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  // ─── Lentille d'affichage M1 (TS-002 EPIC-OBS-009) ────────

  /**
   * Bascule la lentille d'affichage M1 entre Notes et Concepts.
   * Appelé depuis WorkbenchModeOverlay.onLensChange.
   * RC-1 : désactive le toggle pendant le rendu via try/finally.
   * RC-3 : ignore le basculement si isModeSwitching est true.
   *
   * @see TS-002 EPIC-OBS-009
   * @see US-014 T1 RC-1 RC-3
   */
  private handleLensChange(lens: 'notes' | 'concepts'): void {
    if (lens === this.currentLens) return;
    if (this._isLensRendering) return; // RC-1 : ignorer si rendu en cours
    if (this.isModeSwitching) return; // RC-3 : annuler si transition de mode

    // US-015 — Fermer les popovers avant le basculement de lentille
    this.closeAllConceptLensPopovers();

    this._isLensRendering = true;
    this.overlay?.setLensDisabled(true);

    try {
      this.currentLens = lens;
      this.overlay?.setLens(lens);
      this.engine?.setCurrentLens(lens); // US-008 EPIC-OBS-009
      this.leaf.updateHeader?.(); // Rafraîchit le titre de l'onglet (Notes/Concepts)
      this.applyLensToEngine();
    } finally {
      this._isLensRendering = false;
      this.overlay?.setLensDisabled(false);
    }
  }

  /**
   * Handler WebSocket pour le topic concept_lens:update.
   * Accumule les données de lentille et les route vers le moteur si la lentille courante correspond.
   *
   * @see TS-002 EPIC-OBS-009
   */
  private handleConceptLensUpdate(data: ConceptLensUpdatePayload): void {
    if (data.lens === this.currentLens) {
      this.applyLensToEngine();
    }
  }

  /**
   * Route le basculement de lentille vers GraphEngine.
   * En lentille Concepts : appelle renderConceptLens() (swap de pool, losanges, arêtes inférées).
   * En lentille Notes : appelle renderNotesLens() (restauration du pool notes).
   * Remplace l'ancienne logique setInferredLinks/applyFilters (US-014).
   *
   * @see US-014 T4
   */
  private applyLensToEngine(): void {
    if (!this.engine) return;

    // Le highlight RAG (set par rag_highlight) contient des IDs de notes, pas de concepts.
    // Laissé actif en lentille Concepts, il dimmerait tous les concepts. On le clear.
    // Idem en lentille Notes en M1 — la lentille Conversation ne doit pas rester dimmed
    // après une réponse IA : le rendu propre se fait via renderConversationNotesLens.
    if (this.currentWorkbenchGraphMode === 'M1') {
      this.engine.setHighlightNodes(new Set());
      this.engine.setIsHoverActive(false);
    }

    if (this.currentLens === 'concepts') {
      // Utiliser le store TS-007 (conceptNodes / inferredEdges accumulés)
      this.engine.renderConceptLens();
    } else {
      // Lentille Notes : en M1, afficher uniquement les notes mentionnées dans la conversation IA.
      // Hors M1 (cas de transition), restaurer le pool notes classique.
      if (this.currentWorkbenchGraphMode === 'M1') {
        this.renderConversationNotesLens();
      } else {
        this.engine.renderNotesLens();
      }
    }
  }

  /**
   * Ferme tous les popovers liés à la lentille Concepts.
   * Appelé lors des changements de mode M1/M2/M3 et de basculement Notes/Concepts.
   *
   * Doit être appelé AVANT isModeSwitching = true dans applyWorkbenchMode
   * pour que la fermeture ne soit pas bloquée par la garde RC-3.
   *
   * @see US-015 EPIC-OBS-009 T3
   */
  private closeAllConceptLensPopovers(): void {
    this.conceptSourcesPopover?.close();
  }

  // ─── Lentille Concepts — store accumulation (TS-007 EPIC-OBS-009) ───────────

  /**
   * Accumule les données concept-lens d'un échange WS `concept_lens:updated`.
   * Opération SYNCHRONE sans await (RC-3).
   * Déduplication : conceptNodes par id, inferredEdges par source+target+type.
   *
   * @param payload - Payload du topic concept_lens:updated
   * @see TS-007 EPIC-OBS-009
   */
  private accumulateConceptLensData(payload: ConceptLensUpdatedPayload): void {
    // Mettre à jour le sessionId si fourni
    if (payload.sessionId !== undefined) {
      this.conceptLensSessionId = payload.sessionId;
    }

    // Déduplication conceptNodes par id
    const existingNodeIds = new Set(this.conceptNodes.map((n) => n.id));
    for (const node of payload.conceptNodes) {
      if (!existingNodeIds.has(node.id)) {
        this.conceptNodes.push(node);
        existingNodeIds.add(node.id);
      }
    }

    // Déduplication inferredEdges par source+target+type
    const existingEdgeKeys = new Set(
      this.inferredEdges.map((e) => `${e.source}|${e.target}|${e.type}`)
    );
    for (const edge of payload.inferredEdges) {
      const key = `${edge.source}|${edge.target}|${edge.type}`;
      if (!existingEdgeKeys.has(key)) {
        this.inferredEdges.push(edge);
        existingEdgeKeys.add(key);
      }
    }

    // Notifier le GraphEngine avec les nouvelles données
    this.engine?.updateConceptLensData({
      conceptNodes: [...this.conceptNodes],
      inferredEdges: [...this.inferredEdges],
      sessionId: this.conceptLensSessionId,
    });

    // Si la lentille Concepts est active, forcer le rendu immédiatement.
    // Nécessaire quand _isConceptLensActive est false : renderConceptLens() avait retourné
    // tôt au basculement de lentille (pas encore de données) et n'avait pas activé le flag.
    // updateConceptLensData ne re-rend que si _isConceptLensActive est true (RC-2).
    if (this.currentLens === 'concepts') {
      this.applyLensToEngine();
    }
  }

  /**
   * Vide le store concept-lens et notifie le GraphEngine.
   * Opération SYNCHRONE — doit être appelée AVANT tout await dans les transitions.
   * Ne déclenche pas de rechargement du graphe notes.
   *
   * @see TS-007 EPIC-OBS-009
   */
  private resetConceptLensData(): void {
    this.conceptNodes = [];
    this.inferredEdges = [];
    this.conceptLensSessionId = null;

    // Notifier le GraphEngine (stockage sans rendu — pas de requestRedraw)
    this.engine?.updateConceptLensData({
      conceptNodes: [],
      inferredEdges: [],
      sessionId: null,
    });
  }

  // ─── Doublons sémantiques (US-002 EPIC-OBS-009) ───────────

  /**
   * Déclenche le scan de doublons sémantiques via POST /graph/duplicates/scan.
   * Met le bouton en état loading pendant l'appel.
   *
   * @see US-002 EPIC-OBS-009 CA1
   */
  private async triggerDuplicateScan(): Promise<void> {
    if (!this.plugin.apiClient) return;

    try {
      await this.plugin.apiClient.post('graph/duplicates/scan', {});
      // Le résultat arrive via WS 'duplicates:detected' → handleDuplicatesDetected
    } catch (error) {
      console.error('Relinkia: erreur scan doublons', error);
    }
  }

  /**
   * Handler WS 'duplicates:scanning' — met à jour le bouton en état loading.
   *
   * @see US-002 EPIC-OBS-009 CA2
   */
  private handleDuplicatesScanning(_data: DuplicateScanningPayload): void {
    // IMP-080 : indicateur de chargement supprimé avec la toolbar
  }

  /**
   * Handler WS 'duplicates:detected' — convertit les paires en DuplicateEdge[]
   * et les injecte dans le moteur via setDuplicateLinks().
   *
   * @see US-002 EPIC-OBS-009 CA3
   */
  private handleDuplicatesDetected(data: DuplicatesDetectedPayload): void {
    const edges: DuplicateEdge[] = data.pairs.map((pair) => ({
      id: `${pair.noteAId}:${pair.noteBId}`,
      edgeType: 'duplicate' as const,
      source: pair.noteAId,
      target: pair.noteBId,
      similarity: pair.score,
      duplicatePairId: `${pair.noteAId}:${pair.noteBId}`,
      category: 'note-note' as const,
    }));

    this.activeDuplicateEdges = edges;
    this.applyDuplicateOverlay();
  }

  /**
   * Injecte les arêtes duplicate actives dans GraphEngine.
   * Appelé après handleDuplicatesDetected et après reloadGraphData.
   *
   * @see US-002 EPIC-OBS-009
   */
  private applyDuplicateOverlay(): void {
    if (!this.engine) return;
    this.engine.setDuplicateLinks(this.activeDuplicateEdges);
  }

  /**
   * Ouvre le DuplicateActionPopover lors d'un clic sur une arête duplicate.
   *
   * @see US-002 EPIC-OBS-009 CA4
   */
  private handleDuplicateEdgeClick(link: ForceGraphLink, canvasX: number, canvasY: number): void {
    if (!this.duplicatePopover || !this.plugin.apiClient || !this.graphContainer) return;

    const src = typeof link.source === 'object' ? (link.source as { id: string }).id : link.source;
    const tgt = typeof link.target === 'object' ? (link.target as { id: string }).id : link.target;

    // D5 : re-lire l'arête depuis activeDuplicateEdges (source/target non-ordonnés)
    // pour récupérer similarity et duplicatePairId que toForceLink a perdus.
    const duplicateEdge =
      this.activeDuplicateEdges.find(
        (e) => (e.source === src && e.target === tgt) || (e.source === tgt && e.target === src)
      ) ?? null;

    if (!duplicateEdge) return; // arête sans correspondance active — ignorer

    this.duplicatePopover.open(
      duplicateEdge,
      canvasX,
      canvasY,
      this.plugin.apiClient,
      this.plugin.noteMapping,
      this.app,
      (action) => {
        if (action === 'ignored') {
          // Retirer l'arête de la liste active et re-appliquer l'overlay
          this.activeDuplicateEdges = this.activeDuplicateEdges.filter(
            (e) => e.duplicatePairId !== duplicateEdge.duplicatePairId
          );
          this.applyDuplicateOverlay();
        }
      }
    );
  }

  /**
   * Crée ou met à jour le panneau résumé textuel des clusters de maturité.
   * Affiche la liste des clusters avec leur badge coloré et le nombre de nœuds.
   *
   * @param clusters - Tableau de clusters avec nodeIds et badge
   * @see US-001 EPIC-OBS-009 CA2
   */
  private renderClusterSummary(
    clusters: Array<{
      nodeIds: string[];
      badge: 'mature' | 'in_progress' | 'immature';
      score?: number;
    }>
  ): void {
    if (!this.graphContainer) return;

    // Nettoyer le panneau précédent
    this.clearClusterSummary();

    if (clusters.length === 0) return;

    const summary = document.createElement('div');
    summary.className = 'relinkia-cluster-summary';

    const title = document.createElement('p');
    title.className = 'relinkia-cluster-summary-title';
    title.textContent = t('graph.cluster.title');
    summary.appendChild(title);

    // Clés traduites à l'affichage (glossaire § 3 « Maturity » — TS-006 EPIC-OBS-006)
    const BADGE_LABEL_KEYS: Record<'mature' | 'in_progress' | 'immature', PlainKey> = {
      mature: 'graph.cluster.mature',
      in_progress: 'graph.cluster.inProgress',
      immature: 'graph.cluster.immature',
    };

    for (const cluster of clusters) {
      const row = document.createElement('div');
      row.className = 'relinkia-cluster-summary-row';

      const badge = document.createElement('span');
      badge.className = `relinkia-cluster-badge relinkia-cluster-badge--${cluster.badge}`;
      badge.textContent = t(BADGE_LABEL_KEYS[cluster.badge]);

      const count = document.createElement('span');
      count.className = 'relinkia-cluster-summary-count';
      count.textContent = t('common.noteCount', { count: cluster.nodeIds.length });

      row.appendChild(badge);
      row.appendChild(count);
      summary.appendChild(row);
    }

    this.graphContainer.appendChild(summary);
    this.clusterSummaryEl = summary;
  }

  /**
   * Supprime le panneau résumé des clusters de maturité.
   * @see US-001 EPIC-OBS-009
   */
  private clearClusterSummary(): void {
    this.clusterSummaryEl?.remove();
    this.clusterSummaryEl = null;
  }

  /**
   * Affiche un bandeau temporaire "X notes mobilisées sur Y" lors de la transition M2→M1.
   * Auto-dismiss après 5 secondes.
   *
   * @see US-005 EPIC-OBS-009 CA1 CA2
   */
  private showTransitionMessage(selectedCount: number, totalCount: number): void {
    // Annuler un précédent timer si présent
    if (this.transitionMessageTimer !== null) {
      clearTimeout(this.transitionMessageTimer);
      this.transitionMessageTimer = null;
    }

    // Supprimer le bandeau précédent si présent
    this.transitionMessageEl?.remove();
    this.transitionMessageEl = null;

    if (!this.graphContainer) return;

    const el = document.createElement('div');
    el.className = 'relinkia-temp-banner relinkia-transition-message';
    el.textContent = t('graph.transition.selected', { count: selectedCount, total: totalCount });
    this.graphContainer.appendChild(el);
    this.transitionMessageEl = el;

    // Auto-dismiss après 5 secondes
    this.transitionMessageTimer = setTimeout(() => {
      this.transitionMessageEl?.remove();
      this.transitionMessageEl = null;
      this.transitionMessageTimer = null;
    }, 5000);
  }

  /**
   * Affiche le bandeau persistant "Mode analytique actif — [NomCadre]" en mode M3.
   *
   * @see US-006 EPIC-OBS-009 CA1
   */
  private showM3Banner(frameType?: string): void {
    this.hideM3Banner();
    if (!this.graphContainer) return;

    const el = document.createElement('div');
    el.className = 'relinkia-m3-banner';
    el.textContent = frameType
      ? t('graph.m3.bannerWithFrame', { frame: frameType })
      : t('graph.m3.banner');
    this.graphContainer.appendChild(el);
    this.m3BannerEl = el;
  }

  /**
   * Supprime le bandeau M3 actif.
   *
   * @see US-006 EPIC-OBS-009 CA2
   */
  private hideM3Banner(): void {
    this.m3BannerEl?.remove();
    this.m3BannerEl = null;
  }

  private renderMessage(container: HTMLElement, text: string): void {
    const wrapper = container.createDiv({ cls: 'relinkia-graph-message' });
    wrapper.createEl('p', { text });
  }

  // ─── Panneau de configuration flottant (IMP-012) ─────────────

  /**
   * Initialise le panneau de configuration flottant et le bouton ⚙.
   * Lit l'état persisté depuis data.json (sectionStates + forceParams).
   *
   * @see IMP-012
   */
  private async initConfigPanel(): Promise<void> {
    if (!this.graphContainer || !this.filterState) return;

    // Lire l'état persisté depuis data.json
    const data = ((await this.plugin.loadData()) as Record<string, unknown> | null) ?? {};
    const persistedPanelData = data['graphConfigPanel'] as
      | { sectionStates?: SectionAccordionState[]; forceParams?: Partial<GraphForceParams> }
      | undefined;

    this.configPanel = new GraphConfigPanel(this.graphContainer, {
      filterState: this.filterState,
      onFilterChange: () => this.applyFilters(),
      onForceChange: (params) => this.handleForceParamsChange(params),
      onSectionToggle: (key, expanded) => this.persistConfigPanelSectionState(key, expanded),
      initialSectionStates: persistedPanelData?.sectionStates,
      initialForceParams: persistedPanelData?.forceParams,
    });

    // Bouton ⚙ positionné en haut à droite du graphContainer
    this.settingsBtn = document.createElement('button');
    this.settingsBtn.className = 'relinkia-settings-btn';
    this.settingsBtn.title = t('graph.settings.open');
    this.settingsBtn.textContent = '⚙';
    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.configPanel?.toggle();
    });
    this.graphContainer.appendChild(this.settingsBtn);
  }

  /**
   * Applique les nouveaux paramètres de force à la simulation d3.
   * Appelé par GraphConfigPanel.onForceChange.
   *
   * @see IMP-012
   */
  private handleForceParamsChange(params: GraphForceParams): void {
    if (!this.engine) return;
    this.engine.updateForceParams(params);
    void this.persistForceParams(params);
  }

  /**
   * Persiste l'état d'un accordéon de section dans data.json.
   * Utilise serializedDataWrite pour éviter les race conditions.
   *
   * @see IMP-012
   */
  private persistConfigPanelSectionState(key: string, expanded: boolean): void {
    void this.plugin.serializedDataWrite((data) => {
      const panelData =
        (data['graphConfigPanel'] as
          | { sectionStates?: SectionAccordionState[]; forceParams?: Partial<GraphForceParams> }
          | undefined) ?? {};
      const states = panelData.sectionStates ?? [];
      const existingIdx = states.findIndex((s) => s.key === key);
      if (existingIdx >= 0) {
        states[existingIdx] = { key, expanded };
      } else {
        states.push({ key, expanded });
      }
      data['graphConfigPanel'] = { ...panelData, sectionStates: states };
    });
  }

  /**
   * Persiste les paramètres de force dans data.json.
   *
   * @see IMP-012
   */
  private async persistForceParams(params: GraphForceParams): Promise<void> {
    try {
      await this.plugin.serializedDataWrite((data) => {
        const panelData =
          (data['graphConfigPanel'] as
            | { sectionStates?: SectionAccordionState[]; forceParams?: Partial<GraphForceParams> }
            | undefined) ?? {};
        data['graphConfigPanel'] = { ...panelData, forceParams: params };
      });
    } catch (err) {
      console.warn('Relinkia: impossible de persister les paramètres de force', err);
    }
  }
}
