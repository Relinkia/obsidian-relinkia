import { Notice, Plugin, type TFile, type WorkspaceLeaf } from 'obsidian';
import { RelinkiaApiClient } from './services';
import { FileResolverService } from './services/file-resolver-service';
import { ImportProgressService } from './services/import-progress-service';
import type { GraphAction, GraphNode, GraphEdge } from './graph/types/graph-types';
import { ImportService } from './services/import-service';
import { ImportPrepModal } from './modals/import-prep-modal';
import { ImportProgressModal } from './modals/import-progress-modal';
import { NoteMappingService } from './services/note-mapping-service';
import { SettingsApiService } from './services/settings-api.service';
import { StatusBarService } from './services/status-bar-service';
import { SyncService } from './services/sync-service';
import { VaultWatcherService } from './services/vault-watcher-service';
import { WebSocketService } from './services/websocket-service';
import { RelinkiaSettingTab } from './settings';
import type { RelinkiaSettings } from './types/settings';
import { isPersistedSyncQueue, toPersistedPluginData } from './types/persisted-data';
import type { PersistedPluginData } from './types/persisted-data';
import { DEFAULT_SETTINGS, DEFAULT_SERVER_URL } from './types/settings';
import type { ConceptLensUpdatedPayload } from './types/realtime'; // BUG-008
import { SessionExpiredError } from './services/api-error';
import { refreshLocale, t } from './i18n';
import {
  AIPanelView,
  AI_PANEL_VIEW_TYPE,
  GraphView,
  GRAPH_VIEW_TYPE,
  DecouvertesView,
  DECOUVERTES_VIEW_TYPE,
} from './views';
import { reportRejection } from './utils/report-rejection';

/** Intervalle de refresh background du profil (10 minutes en ms). */
const PROFILE_REFRESH_INTERVAL_MS = 600_000;

/**
 * Événement du bus Workbench pour synchroniser GraphView et AIPanelView.
 * Relayé depuis AIPanelView (events SSE) vers GraphView (rendu).
 *
 * @see TS-005 EPIC-032
 * @see TS-007 EPIC-037 (nouveaux types : workbench:open-from-note, workbench:open-from-concept, workbench:transition)
 */
export interface WorkbenchEvent {
  /** Type d'événement Workbench */
  type:
    | 'rag_highlight'
    | 'add_nodes'
    | 'graph_action'
    | 'clear_highlight'
    | 'reset'
    /** Ouverture contextualisée depuis une note Obsidian (TS-007 EPIC-037) */
    | 'workbench:open-from-note'
    /** Ouverture contextualisée depuis un concept Obsidian (TS-007 EPIC-037) */
    | 'workbench:open-from-concept'
    /** Transition entre modes M1/M2/M3 (TS-007 EPIC-037) */
    | 'workbench:transition'
    /** Données concept_lens reçues via SSE en M1 (BUG-008) */
    | 'concept_lens'
    /** Mise à jour des notes mentionnées dans la conversation IA active (M1 lentille Notes) */
    | 'workbench:notes-lens-update'
    /**
     * Signale que l'IA a fini le texte mais calcule encore les concepts.
     * Émis à `text_done` (analysisPending=true) puis à `stop` (analysisPending=false).
     */
    | 'workbench:analysis-pending'
    /**
     * Nouvelle conversation IA démarrée depuis le panneau — le graphe en M1 doit
     * vider tous les états liés à la conversation précédente (concepts, notes, cache).
     */
    | 'workbench:conversation-reset';
  /** IDs de nœuds à surligner (rag_highlight) */
  ragNodeIds?: string[];
  /** Nœuds à ajouter au graphe (add_nodes) */
  nodes?: GraphNode[];
  /** Arêtes à ajouter au graphe (add_nodes) */
  edges?: GraphEdge[];
  /** Actions graphe à appliquer (graph_action) */
  actions?: GraphAction[];
  /**
   * Contexte d'entrée pour open-from-note/concept (TS-007 EPIC-037).
   * Contient la source (note ou concept) et les IDs voisins à surligner.
   */
  entryContext?: {
    type: 'note' | 'concept';
    sourceId: string;
    sourceTitle: string;
    highlightedNoteIds: string[];
  };
  /** Type de transition pour workbench:transition (TS-007 EPIC-037) */
  transitionType?: 'snapshot' | 'expand' | 'frame' | 'unframe';
  /** sessionId pour les transitions nécessitant l'appel API (TS-007 EPIC-037) */
  sessionId?: string;
  /** frameType pour la transition M3 (TS-007 EPIC-037) */
  frameType?: string;
  /** sourceMode pour la transition M3 (TS-007 EPIC-037) */
  sourceMode?: 'M1' | 'M2';
  /** Payload concept_lens (concept_lens) — BUG-008 */
  conceptLensPayload?: ConceptLensUpdatedPayload;
  /**
   * Si true, vide le store concept-lens avant d'accumuler le nouveau payload.
   * Utilisé lors du rechargement d'une conversation historique pour remplacer
   * les concepts existants plutôt que de les cumuler.
   */
  resetConceptLens?: boolean;
  /**
   * IDs des notes mentionnées dans la conversation IA active (workbench:notes-lens-update).
   * Émis par AIPanelView à chaque réception de sources (streaming) et lors du rechargement
   * d'une conversation historique. Consommé par GraphView pour construire la lentille Notes en M1.
   */
  noteIds?: string[];
  /**
   * Si true, remplace l'ensemble des notes mentionnées au lieu de fusionner.
   * Utilisé lors du rechargement d'une conversation historique.
   */
  resetNoteIds?: boolean;
  /** État "IA en train d'analyser les concepts" (workbench:analysis-pending). */
  analysisPending?: boolean;
}

export default class RelinkiaPlugin extends Plugin {
  settings!: RelinkiaSettings;
  apiClient: RelinkiaApiClient | null = null;
  wsService: WebSocketService | null = null;
  noteMapping!: NoteMappingService;
  fileResolver!: FileResolverService;
  vaultWatcher!: VaultWatcherService;
  syncService: SyncService | null = null;
  importService: ImportService | null = null;
  /** Service HTTP du settings tab — exposé pour refreshProfileBackground() (US-002). */
  settingsApiService: SettingsApiService | null = null;
  private wsUnsubscribe: (() => void) | null = null;
  statusBar: StatusBarService | null = null;
  importProgressService: ImportProgressService | null = null;
  private dataWriteLock: Promise<void> = Promise.resolve();

  /**
   * Callback enregistré par GraphView, appelé par AIPanelView pour relayer les events Workbench.
   * Null quand GraphView n'est pas ouverte — vérification null-safe requise côté appelant.
   *
   * @see TS-005 EPIC-032
   */
  onWorkbenchEvent: ((event: WorkbenchEvent) => void) | null = null;

  /**
   * Mode Workbench actif : null si GraphView fermée ou mode non encore défini.
   * Maintenu par GraphView.applyWorkbenchMode() et réinitialisé dans onClose().
   * Lu par AIPanelView pour envoyer lensMode: 'concepts' en M1. (BUG-007)
   */
  workbenchGraphMode: 'M1' | 'M2' | 'M3' | null = null;

  /**
   * Indique si la GraphView est actuellement ouverte.
   * Mis à true dans GraphView.onOpen(), false dans GraphView.onClose().
   *
   * @see TS-008 EPIC-OBS-009
   */
  isGraphViewOpen = false;

  /**
   * Callback appelé par GraphView.onClose() pour notifier les autres vues.
   * AIPanelView l'utilise pour réinitialiser son mode graphe immédiatement.
   *
   * @see TS-008 EPIC-OBS-009
   */
  onGraphViewClosed: (() => void) | null = null;

  /**
   * Callback enregistré par AIPanelView, appelé par GraphView quand l'utilisateur
   * bascule manuellement vers M1 depuis la toolbar. Permet à AIPanelView de rejouer
   * le cache concept-lens vers GraphView sans déclencher un nouveau message.
   */
  onM1Activated: (() => void) | null = null;

  /**
   * Callback notifié à chaque changement de mode graphe (M1/M2/M3 ou null).
   * Permet à AIPanelView de mettre à jour le bandeau "Mode graphe actif".
   */
  onWorkbenchGraphModeChanged: ((mode: 'M1' | 'M2' | 'M3' | null) => void) | null = null;

  /**
   * Flag mutex léger — évite les doubles ouvertures simultanées du graphe.
   * Protection RC-2.
   *
   * @see TS-008 EPIC-OBS-009
   */
  private isOpeningGraph = false;

  /**
   * Vérifie si l'utilisateur a accès à la vue Découvertes.
   * Seul le niveau 'alpha' donne accès — beta et all sont exclus. Null → false (non connecté).
   * US-003 EPIC-062 : restriction de 'alpha+beta' à 'alpha uniquement'.
   */
  private hasDecouvertesAccess(): boolean {
    return this.settings.featureLevel === 'alpha';
  }

  async onload(): Promise<void> {
    // Langue de l'interface = langue d'Obsidian (TS-002) — avant toute construction d'UI.
    refreshLocale();
    await this.loadSettings();
    this.settingsApiService = new SettingsApiService(this);
    this.noteMapping = new NoteMappingService(this);
    this.noteMapping.setDataWriter((fn) => this.serializedDataWrite(fn));
    await this.noteMapping.load();
    this.fileResolver = new FileResolverService(this, this.noteMapping);
    this.vaultWatcher = new VaultWatcherService(this, this.noteMapping, this.fileResolver);
    // If only the refresh token is persisted (e.g. accessToken expired between
    // sessions), proactively refresh before initWebSocket so the WebSocket and
    // ImportProgressService can come up immediately rather than waiting for
    // the first authenticated HTTP call to trigger a 401 + refresh round-trip.
    if (!this.settings.accessToken && this.settings.refreshToken) {
      try {
        await this.settingsApiService.refreshAccessToken();
      } catch {
        // Refresh raté : tokens nettoyés par refreshAccessToken, le plugin
        // poursuit sa boot sans realtime — l'utilisateur devra se reconnecter.
      }
    }
    this.initApiClient();
    this.initWebSocket();
    this.connectWebSocket();
    this.initSync();
    this.initImport();
    this.initStatusBar();
    this.initAiProgressTracking();
    this.addSettingTab(new RelinkiaSettingTab(this.app, this));

    // Refresh périodique du profil en arrière-plan (toutes les 10 minutes).
    // SPIKE-054 : this.registerInterval() est obligatoire — les window.setInterval nus
    // sont gelés par l'OS sur Obsidian mobile (iOS/Android en arrière-plan).
    // TODO v2: envisager safeStorage Electron pour le refresh token (voir SPIKE-053)
    this.registerInterval(
      window.setInterval(() => {
        void this.refreshProfileBackground();
      }, PROFILE_REFRESH_INTERVAL_MS)
    );

    this.registerView(AI_PANEL_VIEW_TYPE, (leaf) => new AIPanelView(leaf, this));
    this.registerView(GRAPH_VIEW_TYPE, (leaf) => new GraphView(leaf, this));
    if (this.hasDecouvertesAccess()) {
      this.registerView(DECOUVERTES_VIEW_TYPE, (leaf) => new DecouvertesView(leaf, this));
    }

    // TS-007 (G55-G57) : noms de commandes en sentence case, sans le nom du plugin ni le mot
    // « command » (la palette affiche déjà « Relinkia: ») ; chaque icône de ruban a pour
    // info-bulle le nom de la commande équivalente (même clé) ; aucun raccourci par défaut.
    // Identifiants en LITTÉRAUX (contrôlés par obsidianmd/commands/no-plugin-id-in-command-id) :
    // figés à partir de la première publication (raccourcis enregistrés sous `relinkia:<id>`) ;
    // les 4 identifiants préfixés `relinkia-` ont été renommés une fois, avant publication
    // (arbitrage PO Q4 TS-007, 2026-10-14). Liste figée par la spec `settings-command-labels`.
    this.addRibbonIcon('brain', t('command.togglePanel'), () => {
      void this.toggleAIPanel();
    });

    this.addRibbonIcon('network', t('command.toggleGraph'), () => {
      void this.toggleGraph();
    });

    if (this.hasDecouvertesAccess()) {
      this.addRibbonIcon('lightbulb', t('command.openDiscoveries'), () => {
        void this.openDecouvertesView();
      });
    }

    this.addCommand({
      id: 'toggle-ai-panel',
      name: t('command.togglePanel'),
      callback: () => {
        void this.toggleAIPanel();
      },
    });

    this.addCommand({
      id: 'show-graph',
      name: t('command.toggleGraph'),
      callback: () => {
        void this.toggleGraph();
      },
    });

    this.addCommand({
      id: 'sync-now',
      name: t('command.syncNow'),
      callback: () => {
        if (!this.syncService) {
          new Notice(t('sync.notice.unavailable'));
          return;
        }
        this.syncService.syncNow();
        new Notice(t('sync.notice.started'));
      },
    });

    this.addCommand({
      id: 'import-vault',
      name: t('command.importVault'),
      callback: () => {
        if (this.settings.importInProgress) {
          new Notice(t('import.notice.alreadyRunning'));
          return;
        }
        if (!this.importService) {
          new Notice(t('import.progress.notConnected'));
          return;
        }
        new ImportPrepModal(this).open();
      },
    });

    this.addCommand({
      id: 'open-app',
      name: t('command.openWebApp'),
      callback: () => {
        const webAppUrl = this.settings.serverUrl.replace(/\/api\/?$/, '');
        if (!webAppUrl) {
          new Notice(t('command.openWebApp.noServer'));
          return;
        }
        window.open(webAppUrl, '_blank');
      },
    });

    if (this.hasDecouvertesAccess()) {
      this.addCommand({
        id: 'open-discoveries',
        name: t('command.openDiscoveries'),
        callback: () => {
          void this.openDecouvertesView();
        },
      });
    }
  }

  onunload(): void {
    this.importProgressService?.stop();
    this.importProgressService = null;
    this.disconnectWebSocket();
    this.statusBar?.destroy();
    this.statusBar = null;
    // TS-001 EPIC-OBS-006 (G12, REV-E `detach-leaves`) : pas de détachement des feuilles au
    // déchargement — Obsidian restaure les vues à leur emplacement au rechargement du plugin.
    this.wsUnsubscribe?.();
    this.wsUnsubscribe = null;
    this.importService?.cancelImport();
    this.importService = null;
    // TS-008 EPIC-OBS-006 : Plugin.onunload() est synchrone (Obsidian n'attend pas la promesse).
    // L'arrêt de la sync reste achevé AVANT l'arrêt du watcher et le flush du mapping ;
    // chaque rejet est journalisé au lieu d'être perdu.
    const syncStopped = this.syncService?.stop();
    if (syncStopped) {
      syncStopped
        .catch(reportRejection('arrêt de la synchronisation au déchargement'))
        .then(() => {
          this.finishUnload();
        })
        .catch(reportRejection('fin du déchargement'));
    } else {
      this.finishUnload();
    }
  }

  /**
   * Suite de onunload() une fois la synchronisation arrêtée (ordre d'origine conservé :
   * apiClient n'est remis à null qu'après la fin du flush, comme avec l'ancien `await`).
   */
  private finishUnload(): void {
    this.syncService = null;
    this.vaultWatcher.stop();
    this.noteMapping.flush().then(() => {
      this.apiClient = null;
    }, reportRejection('sauvegarde du mapping des notes au déchargement'));
  }

  async toggleAIPanel(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(AI_PANEL_VIEW_TYPE);
    if (existing.length > 0) {
      const leaf = existing[0];
      // Vérifier si le panneau est réellement visible (vue chargée ET affichée)
      if (isLeafShown(leaf)) {
        leaf.detach();
      } else {
        await this.app.workspace.revealLeaf(leaf);
      }
      return;
    }
    const leaf = this.app.workspace.getRightLeaf(false);
    if (leaf) {
      await leaf.setViewState({
        type: AI_PANEL_VIEW_TYPE,
        active: true,
      });
      await this.app.workspace.revealLeaf(leaf);
    }
  }

  async toggleGraph(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE);
    if (existing.length > 0) {
      const leaf = existing[0];
      if (isLeafShown(leaf)) {
        leaf.detach();
      } else {
        await this.app.workspace.revealLeaf(leaf);
      }
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    if (leaf) {
      await leaf.setViewState({
        type: GRAPH_VIEW_TYPE,
        active: true,
      });
      await this.app.workspace.revealLeaf(leaf);
    }
  }

  /**
   * Ouvre la vue Découvertes indépendante dans l'espace de travail Obsidian.
   * Remplace l'onglet 'decouvertes' du panneau IA (EPIC-059 — TS-001).
   * Soit révèle la vue existante, soit en crée une nouvelle dans un leaf.
   * Guard défensif : retourne early si l'utilisateur n'a pas accès — US-002 EPIC-061.
   */
  async openDecouvertesView(): Promise<void> {
    if (!this.hasDecouvertesAccess()) return;
    const existing = this.app.workspace.getLeavesOfType(DECOUVERTES_VIEW_TYPE);
    if (existing.length > 0) {
      await this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    if (leaf) {
      await leaf.setViewState({
        type: DECOUVERTES_VIEW_TYPE,
        active: true,
      });
      await this.app.workspace.revealLeaf(leaf);
    }
  }

  /**
   * Ouvre le graphe en M2 temporaire centré sur la note spécifiée.
   * Émet `workbench:open-from-note` après récupération de l'entryContext.
   * N'appelle PAS workbench:transition → le lastGraphMode n'est pas modifié.
   *
   * RC-2 : protégé par `isOpeningGraph` (mutex léger).
   * RC-1 : attend que GraphView.onOpen() ait enregistré son callback.
   * RC-3 : vérifie `isGraphViewOpen` avant et après l'appel API.
   *
   * @see TS-007 EPIC-037
   * @see TS-008 EPIC-OBS-009
   */
  async openGraphFromNote(noteId: string, noteTitle: string): Promise<void> {
    // RC-2 : mutex léger — ignorer si une ouverture est déjà en cours
    if (this.isOpeningGraph) return;
    this.isOpeningGraph = true;
    try {
      await this.ensureGraphViewOpen();
      if (!this.apiClient) return;
      // RC-1 : attendre que GraphView ait enregistré son callback
      await this.waitForWorkbenchCallback();
      // RC-3 : vérifier avant l'appel API
      if (!this.isGraphViewOpen) return;
      try {
        const entryContext = await this.apiClient.get<{
          type: 'note';
          sourceId: string;
          sourceTitle: string;
          highlightedNoteIds: string[];
        }>(`notes/${noteId}/graph-context`);
        // RC-3 : revérifier après l'appel réseau
        if (!this.isGraphViewOpen) return;
        // Sécurité : fallback sur les valeurs appelantes si le backend renvoie un payload incomplet
        this.onWorkbenchEvent?.({
          type: 'workbench:open-from-note',
          entryContext: {
            ...entryContext,
            sourceId: entryContext.sourceId ?? noteId,
            sourceTitle: entryContext.sourceTitle || noteTitle,
            highlightedNoteIds: entryContext.highlightedNoteIds ?? [],
          },
        });
      } catch {
        // Fallback : entryContext minimal si l'API échoue
        if (!this.isGraphViewOpen) return;
        this.onWorkbenchEvent?.({
          type: 'workbench:open-from-note',
          entryContext: {
            type: 'note',
            sourceId: noteId,
            sourceTitle: noteTitle,
            highlightedNoteIds: [],
          },
        });
      }
    } finally {
      this.isOpeningGraph = false;
    }
  }

  /**
   * Ouvre le graphe en M2 temporaire centré sur le concept spécifié.
   * Émet `workbench:open-from-concept` après récupération de l'entryContext.
   * N'appelle PAS workbench:transition → le lastGraphMode n'est pas modifié.
   *
   * RC-2 : protégé par `isOpeningGraph` (mutex léger).
   * RC-1 : attend que GraphView.onOpen() ait enregistré son callback.
   * RC-3 : vérifie `isGraphViewOpen` avant et après l'appel API.
   *
   * @see TS-007 EPIC-037
   * @see TS-008 EPIC-OBS-009
   */
  async openGraphFromConcept(conceptId: string, conceptTitle: string): Promise<void> {
    // RC-2 : mutex léger — ignorer si une ouverture est déjà en cours
    if (this.isOpeningGraph) return;
    this.isOpeningGraph = true;
    try {
      await this.ensureGraphViewOpen();
      if (!this.apiClient) return;
      // RC-1 : attendre que GraphView ait enregistré son callback
      await this.waitForWorkbenchCallback();
      // RC-3 : vérifier avant l'appel API
      if (!this.isGraphViewOpen) return;
      try {
        const entryContext = await this.apiClient.get<{
          type: 'concept';
          sourceId: string;
          sourceTitle: string;
          highlightedNoteIds: string[];
        }>(`concepts/${conceptId}/graph-context`);
        // RC-3 : revérifier après l'appel réseau
        if (!this.isGraphViewOpen) return;
        // Sécurité : certaines versions du backend ne renvoient pas sourceTitle
        // ou le renvoient vide → fallback sur le titre passé par l'appelant.
        this.onWorkbenchEvent?.({
          type: 'workbench:open-from-concept',
          entryContext: {
            ...entryContext,
            sourceId: entryContext.sourceId ?? conceptId,
            sourceTitle: entryContext.sourceTitle || conceptTitle,
            highlightedNoteIds: entryContext.highlightedNoteIds ?? [],
          },
        });
      } catch {
        // Fallback : entryContext minimal si l'API échoue
        if (!this.isGraphViewOpen) return;
        this.onWorkbenchEvent?.({
          type: 'workbench:open-from-concept',
          entryContext: {
            type: 'concept',
            sourceId: conceptId,
            sourceTitle: conceptTitle,
            highlightedNoteIds: [],
          },
        });
      }
    } finally {
      this.isOpeningGraph = false;
    }
  }

  /**
   * Attend que `onWorkbenchEvent` soit enregistré par GraphView.onOpen().
   * Polling toutes les 50ms, timeout à 1000ms.
   * Se résout toujours (pas de rejet) — l'appelant vérifie `isGraphViewOpen` après.
   *
   * @see TS-008 EPIC-OBS-009 RC-1
   */
  private waitForWorkbenchCallback(): Promise<void> {
    const POLL_INTERVAL_MS = 50;
    const MAX_WAIT_MS = 1000;
    return new Promise<void>((resolve) => {
      if (this.onWorkbenchEvent !== null) {
        resolve();
        return;
      }
      let elapsed = 0;
      const timer = window.setInterval(() => {
        elapsed += POLL_INTERVAL_MS;
        if (this.onWorkbenchEvent !== null) {
          window.clearInterval(timer);
          resolve();
        } else if (elapsed >= MAX_WAIT_MS) {
          window.clearInterval(timer);
          console.error(
            '[Relinkia] TS-008: GraphView callback not ready after 1s — workbench event dropped.'
          );
          resolve();
        }
      }, POLL_INTERVAL_MS);
    });
  }

  /**
   * S'assure que la GraphView est ouverte (crée si absente, révèle si cachée).
   *
   * @see TS-007 EPIC-037
   */
  private async ensureGraphViewOpen(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(GRAPH_VIEW_TYPE);
    if (existing.length > 0) {
      const leaf = existing[0];
      if (!isLeafShown(leaf)) {
        await this.app.workspace.revealLeaf(leaf);
      }
      return;
    }
    const leaf = this.app.workspace.getLeaf(false);
    if (leaf) {
      await leaf.setViewState({ type: GRAPH_VIEW_TYPE, active: true });
      await this.app.workspace.revealLeaf(leaf);
    }
  }

  /**
   * Force la synchronisation d'un fichier vault spécifique.
   * Utilisé quand le mapping est absent (note non synchronisée).
   */
  async forceSyncFile(vaultPath: string): Promise<void> {
    if (!this.syncService) return;
    const file = this.app.vault.getAbstractFileByPath(vaultPath) as TFile | null;
    if (!file) return;
    const content = await this.app.vault.read(file);
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const buffer = await crypto.subtle.digest('SHA-256', data);
    const hash = Array.from(new Uint8Array(buffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    this.syncService.onChange({
      vaultPath,
      content,
      hash,
      modifiedAt: new Date(file.stat.mtime).toISOString(),
    });
  }

  /**
   * Sérialise les écritures dans data.json pour éviter les race conditions
   * entre NoteMappingService.persist() et SyncService.persistQueue().
   */
  serializedDataWrite(fn: (data: Record<string, unknown>) => void): Promise<void> {
    this.dataWriteLock = this.dataWriteLock.then(async () => {
      const data: PersistedPluginData = toPersistedPluginData(await this.loadData()) ?? {};
      fn(data);
      await this.saveData(data);
    });
    return this.dataWriteLock;
  }

  /**
   * Réindexation complète du vault — non implémenté.
   * Appelé depuis le bouton "Réindexer le vault" dans les settings (US-004).
   * @throws {Error} Not implemented — attrapé par le handler du bouton dans settings-tab.ts
   */
  reindexVault(): void {
    throw new Error('Not implemented');
  }

  async loadSettings(): Promise<void> {
    const data = toPersistedPluginData(await this.loadData());
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);

    // Migration : serverUrl vide → DEFAULT_SERVER_URL (utilisateurs pré-IMP-002)
    if (!this.settings.serverUrl) {
      this.settings.serverUrl = DEFAULT_SERVER_URL;
      this.settings.useCustomServerUrl = false;
      await this.saveSettings();
    } else if (
      this.settings.serverUrl !== DEFAULT_SERVER_URL &&
      !Object.prototype.hasOwnProperty.call(data, 'useCustomServerUrl')
    ) {
      // Utilisateurs avec une URL custom déjà configurée manuellement
      this.settings.useCustomServerUrl = true;
      await this.saveSettings();
    }
  }

  async saveSettings(): Promise<void> {
    // Préserver les clés hors-settings (noteMapping, graphSessions, pendingQueue, …)
    // écrites par d'autres services via serializedDataWrite. `saveData(this.settings)`
    // écraserait brutalement ces clés à chaque appel.
    await this.serializedDataWrite((data) => {
      Object.assign(data, this.settings);
    });
  }

  initApiClient(): void {
    if (!this.settings.serverUrl) {
      this.apiClient = null;
      return;
    }
    this.apiClient = new RelinkiaApiClient({
      baseUrl: this.settings.serverUrl,
      getToken: () => this.settings.accessToken,
      getRefreshToken: () => this.settings.refreshToken,
      onTokenRefreshed: (accessToken, refreshToken) => {
        this.settings.accessToken = accessToken;
        this.settings.refreshToken = refreshToken;
        this.saveSettings().catch(reportRejection('sauvegarde des jetons rafraîchis'));
        this.ensureRealtimeConnections();
      },
      onUnauthorized: () => {
        this.settings.accessToken = null;
        this.settings.refreshToken = null;
        this.saveSettings().catch(
          reportRejection('sauvegarde de la déconnexion (session expirée)')
        );
      },
      // BUG-176/T5a: 429 GESTURE_QUOTA_EXCEEDED — stocker les details du quota, ne pas retenter
      // credits = crédits RESTANTS = Math.max(0, quotaLimit - quotaUsed) ; 0 à épuisement complet.
      onQuotaExceeded: (message, details) => {
        if (details?.quotaLimit != null) this.settings.creditsMax = details.quotaLimit;
        if (details?.quotaUsed != null)
          this.settings.credits = Math.max(
            0,
            details.quotaLimit != null ? details.quotaLimit - details.quotaUsed : 0
          );
        this.saveSettings().catch(reportRejection('sauvegarde du quota de crédits'));
        new Notice(message, 6000);
      },
    });
  }

  initWebSocket(): void {
    this.wsService?.disconnect();
    if (!this.settings.serverUrl || !this.settings.accessToken) {
      this.wsService = null;
      return;
    }
    this.wsService = new WebSocketService({
      serverUrl: this.settings.serverUrl,
      getToken: () => this.settings.accessToken,
      onAuthError: async () => {
        const client = this.apiClient;
        if (!client) return false;
        return client.refreshAccessToken();
      },
    });
    this.wsService.connect();
  }

  /**
   * Stub WebSocket — connecte le WebSocket si un token est présent.
   * Appelé depuis onload() après l'authentification réussie.
   * Implémentation réelle prévue dans une epic dédiée WebSocket.
   *
   * TODO : implémenter la connexion WebSocket réelle (EPIC-OBS-009 ou similaire)
   */
  connectWebSocket(): void {
    if (!this.settings.accessToken) return;
    // Stub : initWebSocket() gère déjà la connexion via wsService
    // Cette méthode est le point d'entrée explicite post-login
  }

  /**
   * Stub WebSocket — déconnecte le WebSocket actif.
   * Appelé depuis onunload() et lors d'un logout.
   * Implémentation réelle prévue dans une epic dédiée WebSocket.
   *
   * TODO : implémenter la déconnexion WebSocket réelle (EPIC-OBS-009 ou similaire)
   */
  disconnectWebSocket(): void {
    this.wsService?.disconnect();
    this.wsService = null;
  }

  /**
   * Réinitialise le client API et le WebSocket avec l'URL courante.
   * Appelé depuis le settings tab lors d'un changement d'URL serveur.
   */
  reinitializeConnections(): void {
    this.initApiClient();
    this.initWebSocket();
    this.initSync();
    this.initImport();
    this.initAiProgressTracking();
    // Notifier les panneaux IA actifs pour relancer le chargement (BUG-035)
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof AIPanelView) {
        leaf.view.onConnectionRestored();
      }
    });
  }

  /**
   * Refresh du profil utilisateur en arrière-plan — déclenché par registerInterval.
   *
   * Règles (SPIKE-054, S-SETTINGS-009) :
   * - Si pas de token → return immédiat (pas d'appel réseau)
   * - Si SessionExpiredError → reset auth silencieux (tokens invalidés, pas de Notice)
   * - Si succès → met à jour settings.profile + saveSettings()
   * - NE DÉCLENCHE JAMAIS this.display() — règle anti-boucle absolue
   *
   * L'utilisateur verra l'état déconnecté au prochain affichage du settings tab.
   *
   * @see SPIKE-054 registerInterval vs window.setInterval nu
   * @see US-002 CA6 — Mise à jour silencieuse des crédits
   */
  async refreshProfileBackground(): Promise<void> {
    if (!this.settings.accessToken || !this.settingsApiService) return;

    try {
      const profile = await this.settingsApiService.getProfile();
      if (profile.featureLevel != null) this.settings.featureLevel = profile.featureLevel;
      // BUG-176/T5b: lire le contrat réel (subscription.plan), retirer les champs fantômes (plan/credits/creditsMax/resetDate)
      if (profile.subscription?.plan != null) this.settings.plan = profile.subscription.plan;
      // credits/creditsMax/resetDate ne sont pas dans /users/me — alimentés par onQuotaExceeded (details du 429)
      this.settings.profileLastSynced = new Date().toISOString();
      await this.saveSettings();
      // PAS de display() ici — éviter les boucles de re-render
    } catch (err: unknown) {
      if (err instanceof SessionExpiredError) {
        // Reset silencieux : invalider les tokens sans Notice
        this.settings.accessToken = null;
        this.settings.refreshToken = null;
        await this.saveSettings();
      }
      // Autres erreurs réseau (500, timeout, backend injoignable) : fail silencieux
      // Les données en cache restent affichées — pas de crash, pas de Notice
    }
  }

  /**
   * Initialise la synchronisation incrémentale si l'utilisateur est connecté.
   * Le VaultWatcher est démarré avec le SyncService comme listener.
   * La queue persistée est restaurée depuis data.json (CA4).
   * La reconnexion WebSocket déclenche un flush automatique (CA2).
   */
  initSync(): void {
    // Arrêter l'instance précédente pour éviter les zombies avec stale baseUrl (IMP-005)
    void this.syncService?.stop();

    if (!this.apiClient) {
      console.warn('[Relinkia] Sync not initialized — no API client (not logged in?)');
      this.syncService = null;
      return;
    }

    this.syncService = new SyncService(this.apiClient, this.noteMapping, {
      readFile: async (vaultPath: string) => {
        const file = this.app.vault.getAbstractFileByPath(vaultPath);
        if (!file) return '';
        return this.app.vault.read(file as TFile);
      },
      getExcludedFolders: () => this.settings.excludedFolders,
      getAutoSyncEnabled: () => this.settings.autoSyncEnabled,
      persistQueue: async (queue) => {
        await this.serializedDataWrite((data) => {
          data.pendingQueue = queue;
        });
      },
    });

    // Restaurer la queue persistée (CA4)
    this.loadData()
      .then((raw: unknown) => {
        const data = toPersistedPluginData(raw);
        if (isPersistedSyncQueue(data?.pendingQueue) && this.syncService) {
          this.syncService.restore(data.pendingQueue);
          delete data.pendingQueue;
          this.saveData(data).catch(
            reportRejection('nettoyage de la file de synchronisation persistée')
          );
        }
      })
      .catch(reportRejection('restauration de la file de synchronisation persistée'));

    this.syncService.start();
    console.warn('[Relinkia] Sync initialized — watching vault for changes');

    this.vaultWatcher.start({
      onChange: (change) => this.syncService?.onChange(change),
      onDelete: (deletion) => this.syncService?.onDelete(deletion),
      onRename: (rename) => this.syncService?.onRename(rename),
    });

    // Écouter la reconnexion WebSocket pour déclencher le flush (CA2)
    if (this.wsService) {
      let wasDisconnected = false;
      this.wsUnsubscribe = this.wsService.onStateChange((state) => {
        if (state === 'disconnected' || state === 'reconnecting') {
          wasDisconnected = true;
        }
        if (state === 'connected' && wasDisconnected) {
          wasDisconnected = false;
          this.syncService?.triggerFlush();
        }
        // IMP-041 T8 — Capturer et persister le fuseau horaire IANA à la (re)connexion WS.
        // Electron/Obsidian expose Intl.DateTimeFormat ; fire-and-forget, silencieux en cas d'erreur.
        if (state === 'connected' && this.apiClient) {
          try {
            const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            if (timezone) {
              this.apiClient.patch<void>('users/me/preferences', { timezone }).catch(() => {
                // Best-effort — le fallback UTC reste actif côté serveur
              });
            }
          } catch {
            // Silencieux si Intl n'est pas disponible
          }
        }
      });
    }
  }

  /**
   * Initialise l'ImportService si l'utilisateur est connecté.
   * Reprend automatiquement un import interrompu via ImportProgressModal (CA8).
   */
  initImport(): void {
    if (!this.apiClient) {
      this.importService = null;
      return;
    }

    this.importService = new ImportService(
      this.apiClient,
      this.fileResolver,
      this.noteMapping,
      this.syncService,
      {
        readFile: (file) => this.app.vault.read(file),
        saveSettings: async (partial) => {
          Object.assign(this.settings, partial);
          await this.saveSettings();
        },
        persistNoteMapping: () => this.noteMapping.flush(),
      }
    );

    // Reprise automatique si un import a été interrompu au dernier démarrage
    if (this.settings.importInProgress) {
      console.warn('[Relinkia] Import was interrupted — opening resume modal');
      this.app.workspace.onLayoutReady(() => {
        new ImportProgressModal(this, { isResume: true }).open();
      });
      // NE PAS appeler resumeImport() ici — la modal le fait dans onOpen()
      return;
    }

    // Recovery : un import a eu lieu (lastImportCount > 0) mais le mapping est vide.
    // Symptôme classique du bug saveSettings() qui écrasait `noteMapping` dans data.json.
    // On relance un resumeImport silencieusement — les notes déjà connues serveur-side
    // renverront `status: 'unchanged'`, donc pas de charge IA. Seul le mapping local
    // est repeuplé.
    if (
      this.settings.lastImportCount &&
      this.settings.lastImportCount > 0 &&
      this.noteMapping.size === 0
    ) {
      console.warn(
        `[Relinkia] noteMapping vide alors que ${this.settings.lastImportCount} notes ont été importées — reconstruction en cours`
      );
      this.app.workspace.onLayoutReady(() => {
        new Notice(t('notice.restoringLinks'), 5000);
        this.importService?.resumeImport().catch((err) => {
          console.error('[Relinkia] Recovery resumeImport failed', err);
        });
      });
    }
  }

  /**
   * Initialise la status bar si l'utilisateur est connecté.
   * Affiche l'état de synchronisation en temps réel.
   */
  private initStatusBar(): void {
    const sync = this.syncService;
    if (!sync) {
      return;
    }

    const statusBarEl = this.addStatusBarItem();
    this.statusBar = new StatusBarService(statusBarEl, this.noteMapping);
    this.statusBar.subscribe((listener) => sync.onStatusChange(listener));
  }

  /**
   * Initialise le suivi de progression IA si le WebSocket et la status bar sont disponibles.
   * Appelé après initStatusBar() dans onload() et dans reinitializeConnections().
   * @see IMP-011
   */
  /**
   * Idempotent: brings up the WebSocket and the AI progress subscriber if
   * an access token is now available. Called from every code path that
   * acquires a token (RelinkiaApiClient.onTokenRefreshed, SettingsApiService
   * after login/refresh) so we don't silently miss progress events when
   * the token only arrives after onload().
   */
  ensureRealtimeConnections(): void {
    if (!this.settings.accessToken) return;
    if (!this.wsService) {
      this.initWebSocket();
    }
    if (!this.importProgressService) {
      this.initAiProgressTracking();
    }
  }

  private initAiProgressTracking(): void {
    if (!this.wsService || !this.statusBar) return;

    if (!this.importProgressService) {
      this.importProgressService = new ImportProgressService(this);
    }
    this.importProgressService.start(this.wsService, this.statusBar);
  }
}

/**
 * Une feuille est « affichée » si sa vue est réellement chargée (pas une vue différée,
 * Obsidian 1.7.2+) et que son conteneur est visible. Une vue différée n'est jamais
 * considérée affichée : `revealLeaf` la chargera.
 * @see TS-001 EPIC-OBS-006 (G13)
 */
export function isLeafShown(leaf: WorkspaceLeaf): boolean {
  if (leaf.isDeferred) return false;
  return leaf.view.containerEl.isShown();
}
