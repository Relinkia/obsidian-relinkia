import type { RelinkiaApiClient } from './api-client';
import { ApiError } from './api-error';
import type { WebSocketService } from './websocket-service';
import type { NoteMappingApi } from '../types/note-mapping';
import type {
  NoteContextState,
  NoteContextListener,
  NoteConceptsResponse,
  SuggestionsResponse,
} from '../types/note-context';
import type {
  ConceptExtractionStartPayload,
  ConceptExtractionCompletedPayload,
  ConceptMergedPayload,
  SuggestionsConnectionsPayload,
  EmbeddingsReadyPayload,
} from '../types/realtime';
import { reportRejection } from '../utils/report-rejection';

const DEBOUNCE_MS = 300;
const SYNC_FALLBACK_MS = 10_000;
const WS_COOLDOWN_MS = 1000; // Ignore WS events for 1s after local action

export class NoteContextService {
  private state: NoteContextState = { status: 'idle' };
  private listeners = new Set<NoteContextListener>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private abortController: AbortController | null = null;
  private currentVaultPath: string | null = null;
  private wsUnsubscribeState: (() => void) | null = null;
  private mappingUnsubscribe: (() => void) | null = null;
  private syncFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private wsCooldownUntil = 0; // Timestamp until which WS events are ignored

  private handleExtracting = (data: ConceptExtractionStartPayload) =>
    this.onConceptExtracting(data);
  private handleExtracted = (data: ConceptExtractionCompletedPayload) =>
    this.onConceptExtracted(data);
  private handleMerged = (data: ConceptMergedPayload) => this.onConceptMerged(data);
  private handleSuggestionsConnections = (data: SuggestionsConnectionsPayload) =>
    this.onSuggestionsConnections(data);
  private handleEmbeddingsReady = (data: EmbeddingsReadyPayload) => this.onEmbeddingsReady(data);

  constructor(
    private getApiClient: () => RelinkiaApiClient | null,
    private noteMapping: NoteMappingApi,
    private wsService?: WebSocketService | null,
    private triggerSyncForPath?: (vaultPath: string) => void
  ) {
    this.subscribeToWs();
    this.subscribeToMapping();
  }

  /**
   * Appelé par la vue quand la note active change.
   * @param vaultPath — chemin complet de la note dans le vault, ou null si pas de note markdown active
   */
  onActiveNoteChange(vaultPath: string | null): void {
    // Pas de note markdown active (graphe, settings, etc.)
    if (!vaultPath) {
      this.cancelPending();
      this.currentVaultPath = null;
      this.setState({ status: 'no-note' });
      return;
    }

    // Même note — ignorer
    if (vaultPath === this.currentVaultPath) {
      return;
    }

    this.currentVaultPath = vaultPath;
    this.cancelPending();

    // Debounce
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.loadContext(vaultPath).catch(reportRejection('chargement du contexte de la note'));
    }, DEBOUNCE_MS);
  }

  /**
   * Charge le contexte immédiatement, sans debounce.
   * Utilisé au démarrage pour éviter le délai de 300ms.
   */
  loadImmediate(vaultPath: string): void {
    if (!vaultPath) return;
    this.currentVaultPath = vaultPath;
    this.cancelPending();
    this.loadContext(vaultPath).catch(reportRejection('chargement du contexte de la note'));
  }

  /** Abonne un listener aux changements d'état */
  subscribe(listener: NoteContextListener): () => void {
    this.listeners.add(listener);
    // Émettre l'état courant immédiatement
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** État courant (lecture seule) */
  getState(): NoteContextState {
    return this.state;
  }

  /** Force le rechargement du contexte pour la note courante */
  refresh(): void {
    if (!this.currentVaultPath) return;

    this.cancelPending();

    // If the note is not in the mapping, trigger a sync first.
    // The mappingSet listener will call loadContext once the mapping is created.
    const entry = this.noteMapping.getByPath(this.currentVaultPath);
    if (!entry && this.triggerSyncForPath) {
      this.setState({ status: 'loading', vaultPath: this.currentVaultPath });
      this.triggerSyncForPath(this.currentVaultPath);
      return;
    }

    this.loadContext(this.currentVaultPath).catch(
      reportRejection('chargement du contexte de la note')
    );
  }

  /**
   * Relance le chargement de la note courante si l'état est not-connected.
   * Appelé depuis AIPanelView.onConnectionRestored() après reinitializeConnections().
   */
  retryIfNotConnected(): void {
    if (this.state.status === 'not-connected' && this.currentVaultPath) {
      this.loadContext(this.currentVaultPath).catch(
        reportRejection('chargement du contexte de la note')
      );
    }
  }

  /**
   * Retire un concept localement du state (mise à jour optimiste).
   * Utilisé après validation/rejet pour éviter un rechargement complet.
   * Ne notifie PAS les listeners pour éviter un re-render qui casserait l'animation.
   */
  removeConceptLocally(conceptId: string): void {
    const state = this.state;
    if (state.status !== 'loaded' && state.status !== 'extracting') return;

    // Activer le cooldown pour ignorer les événements WS qui suivent
    this.wsCooldownUntil = Date.now() + WS_COOLDOWN_MS;

    // Mettre à jour le state SANS notifier les listeners (l'animation CSS gère le retrait visuel)
    const updatedConcepts = state.concepts.filter((c) => c._id !== conceptId);
    this.state = {
      ...state,
      concepts: updatedConcepts,
    };
  }

  /**
   * Retire une suggestion localement du state (mise à jour optimiste).
   * Utilisé après validation/dismiss pour éviter un rechargement complet.
   * Ne notifie PAS les listeners pour éviter un re-render qui casserait l'animation.
   */
  removeSuggestionLocally(targetNoteId: string): void {
    const state = this.state;
    if (state.status !== 'loaded' && state.status !== 'extracting') return;

    // Activer le cooldown pour ignorer les événements WS qui suivent
    this.wsCooldownUntil = Date.now() + WS_COOLDOWN_MS;

    // Mettre à jour le state SANS notifier les listeners (l'animation CSS gère le retrait visuel)
    const updatedSuggestions = state.suggestions.filter((s) => s._id !== targetNoteId);
    this.state = {
      ...state,
      suggestions: updatedSuggestions,
    };
  }

  /** Nettoyage — à appeler dans onClose() de la vue */
  destroy(): void {
    this.cancelPending();
    this.unsubscribeFromWs();
    this.mappingUnsubscribe?.();
    this.mappingUnsubscribe = null;
    this.listeners.clear();
  }

  private subscribeToWs(): void {
    if (!this.wsService) return;

    this.wsService.on('concepts:extracting', this.handleExtracting);
    this.wsService.on('concepts:extracted', this.handleExtracted);
    this.wsService.on('concepts:merged', this.handleMerged);
    this.wsService.on('suggestions:connections', this.handleSuggestionsConnections);
    this.wsService.on('embeddings:ready', this.handleEmbeddingsReady);

    // Écouter la reconnexion pour déclencher un refresh
    let wasDisconnected = false;
    this.wsUnsubscribeState = this.wsService.onStateChange((state) => {
      if (state === 'disconnected' || state === 'reconnecting') {
        wasDisconnected = true;
      }
      if (state === 'connected' && wasDisconnected) {
        wasDisconnected = false;
        this.refresh();
      }
    });
  }

  private unsubscribeFromWs(): void {
    if (!this.wsService) return;

    this.wsService.off('concepts:extracting', this.handleExtracting);
    this.wsService.off('concepts:extracted', this.handleExtracted);
    this.wsService.off('concepts:merged', this.handleMerged);
    this.wsService.off('suggestions:connections', this.handleSuggestionsConnections);
    this.wsService.off('embeddings:ready', this.handleEmbeddingsReady);

    this.wsUnsubscribeState?.();
    this.wsUnsubscribeState = null;
  }

  private subscribeToMapping(): void {
    this.mappingUnsubscribe = this.noteMapping.onSet((vaultPath) => {
      // When a mapping is created/updated for the current note, reload context
      // but only if no request is already in flight (abortController === null means
      // we're waiting for the mapping, not waiting for an API response)
      if (
        vaultPath === this.currentVaultPath &&
        this.state.status === 'loading' &&
        !this.abortController
      ) {
        this.clearSyncFallback();
        this.loadContext(vaultPath).catch(reportRejection('chargement du contexte de la note'));
      }
    });
  }

  private onConceptExtracting(data: ConceptExtractionStartPayload): void {
    const currentNoteId = this.getCurrentNoteId();
    if (!currentNoteId || data.noteId !== currentNoteId) return;

    const state = this.state;
    if (state.status === 'loaded' || state.status === 'extracting') {
      this.setState({
        status: 'extracting',
        vaultPath: state.vaultPath,
        noteId: state.noteId,
        concepts: state.concepts,
        suggestions: state.suggestions,
        hasEmbedding: state.hasEmbedding,
      });
    } else if (state.status === 'loading' && 'vaultPath' in state) {
      this.setState({
        status: 'extracting',
        vaultPath: state.vaultPath,
        noteId: currentNoteId,
        concepts: [],
        suggestions: [],
        hasEmbedding: false,
      });
    }
  }

  private onConceptExtracted(data: ConceptExtractionCompletedPayload): void {
    const currentNoteId = this.getCurrentNoteId();
    if (!currentNoteId || data.noteId !== currentNoteId) return;

    // Ignorer si on est en cooldown (action locale récente)
    if (Date.now() < this.wsCooldownUntil) return;

    this.refresh();
  }

  private onConceptMerged(_data: ConceptMergedPayload): void {
    if (!this.getCurrentNoteId()) return;

    // Ignorer si on est en cooldown (action locale récente)
    if (Date.now() < this.wsCooldownUntil) return;

    this.refresh();
  }

  private onSuggestionsConnections(data: SuggestionsConnectionsPayload): void {
    const currentNoteId = this.getCurrentNoteId();
    if (!currentNoteId || data.noteId !== currentNoteId) return;

    // Ignorer si on est en cooldown (action locale récente)
    if (Date.now() < this.wsCooldownUntil) return;

    if (!Array.isArray(data.suggestions)) {
      console.warn('[Relinkia] Invalid suggestions:connections payload', data);
      return;
    }

    const state = this.state;
    if (state.status === 'loaded' || state.status === 'extracting') {
      this.setState({
        status: 'loaded',
        vaultPath: state.vaultPath,
        noteId: state.noteId,
        concepts: state.concepts,
        suggestions: data.suggestions,
        hasEmbedding: state.hasEmbedding,
      });
    }
  }

  private onEmbeddingsReady(data: EmbeddingsReadyPayload): void {
    const currentNoteId = this.getCurrentNoteId();
    if (!currentNoteId || data.noteId !== currentNoteId) return;

    const state = this.state;
    if (state.status === 'loaded' || state.status === 'extracting') {
      this.setState({
        ...state,
        hasEmbedding: true,
      });
    }
  }

  private getCurrentNoteId(): string | null {
    if (!this.currentVaultPath) return null;
    const entry = this.noteMapping.getByPath(this.currentVaultPath);
    return entry?.noteId ?? null;
  }

  private async loadContext(vaultPath: string): Promise<void> {
    const apiClient = this.getApiClient();

    // Pas connecté
    if (!apiClient) {
      this.setState({ status: 'not-connected' });
      return;
    }

    // Résoudre le noteId
    const entry = this.noteMapping.getByPath(vaultPath);

    if (!entry) {
      // Try to trigger a sync — the mappingSet listener will call loadContext
      // once the mapping is created. This handles the startup race condition
      // where the panel loads before the initial sync completes.
      if (this.triggerSyncForPath) {
        this.setState({ status: 'loading', vaultPath });
        this.triggerSyncForPath(vaultPath);
        // Fallback: if the sync doesn't produce a mapping entry within the timeout,
        // show not-synced so the user isn't stuck on a spinner forever.
        this.clearSyncFallback();
        this.syncFallbackTimer = setTimeout(() => {
          this.syncFallbackTimer = null;
          if (this.currentVaultPath === vaultPath && this.state.status === 'loading') {
            this.setState({ status: 'not-synced', vaultPath });
          }
        }, SYNC_FALLBACK_MS);
        return;
      }
      this.setState({ status: 'not-synced', vaultPath });
      return;
    }

    const { noteId } = entry;

    // Indiquer le chargement
    this.setState({ status: 'loading', vaultPath });

    // Créer un AbortController pour cette requête
    this.abortController = new AbortController();

    try {
      // Fetch concepts + suggestions en parallèle
      const [conceptsResult, suggestionsResult] = await Promise.allSettled([
        apiClient.get<NoteConceptsResponse>(`notes/${noteId}/concepts`),
        apiClient.get<SuggestionsResponse>(`ai/suggestions/${noteId}`),
      ]);

      // Vérifier que la note active n'a pas changé pendant le fetch
      if (this.currentVaultPath !== vaultPath) {
        return; // Réponse stale — ignorer
      }

      // If concepts request got a 404, the note no longer exists server-side
      // → clean the stale mapping entry and show not-synced
      if (
        conceptsResult.status === 'rejected' &&
        conceptsResult.reason instanceof ApiError &&
        conceptsResult.reason.status === 404
      ) {
        this.noteMapping.delete(vaultPath);
        this.setState({ status: 'not-synced', vaultPath });
        return;
      }

      const concepts = conceptsResult.status === 'fulfilled' ? conceptsResult.value.items : [];
      const suggestions =
        suggestionsResult.status === 'fulfilled' ? suggestionsResult.value.items : [];
      const hasEmbedding =
        suggestionsResult.status === 'fulfilled'
          ? suggestionsResult.value.meta.hasEmbedding
          : false;

      const conceptsExtractedAt =
        conceptsResult.status === 'fulfilled'
          ? (conceptsResult.value.conceptsExtractedAt ?? null)
          : null;

      this.setState({
        status: 'loaded',
        vaultPath,
        noteId,
        concepts,
        suggestions,
        hasEmbedding,
        conceptsExtractedAt, // US-001 EPIC-066
      });
    } catch (error: unknown) {
      // Requête annulée — ignorer silencieusement
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      // Vérifier que la note n'a pas changé
      if (this.currentVaultPath !== vaultPath) {
        return;
      }

      const message = error instanceof Error ? error.message : 'Erreur inconnue';
      this.setState({ status: 'error', vaultPath, message });
    }
  }

  private cancelPending(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.clearSyncFallback();
  }

  private clearSyncFallback(): void {
    if (this.syncFallbackTimer) {
      clearTimeout(this.syncFallbackTimer);
      this.syncFallbackTimer = null;
    }
  }

  private setState(newState: NoteContextState): void {
    this.state = newState;
    for (const listener of this.listeners) {
      listener(newState);
    }
  }
}
