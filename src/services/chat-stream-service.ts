import { EventSourceParserStream } from 'eventsource-parser/stream';
import type {
  ChatStreamRequest,
  ChatStreamCallbacks,
  ChatStreamEvent,
  SseConceptLensPayload,
} from '../types/chat-stream';
import type { ConceptLensUpdatedPayload } from '../types/realtime';
import { reportRejection } from '../utils/report-rejection';
import { fitHistoryToBodyBudget } from '../utils/chat-history';
import { t } from '../i18n';
import { aiKeyErrorFromBody } from './ai-key-errors'; // IMP-136

/**
 * Normalise le payload SSE `conceptLens` du backend vers ConceptLensUpdatedPayload.
 * Le backend SSE utilise `concepts[]` + `inferredRelations[]` tandis que le format
 * interne (WebSocket / accumulateConceptLensData) utilise `conceptNodes[]` + `inferredEdges[]`.
 */
function normalizeSseConceptLens(raw: SseConceptLensPayload): ConceptLensUpdatedPayload {
  return {
    conceptNodes: (raw.concepts ?? []).map((c) => ({
      id: c.name,
      label: c.name,
      sourceNoteIds: c.sourceNoteIds,
      isNew: c.isNew,
    })),
    inferredEdges: (raw.inferredRelations ?? []).map((r) => ({
      source: r.sourceConceptName,
      target: r.targetConceptName,
      type: r.relationType,
      justification: r.justification,
      isInferred: true,
    })),
    sessionId: null,
  };
}

const FIRST_TOKEN_TIMEOUT_MS = 30_000;

export interface ChatStreamServiceConfig {
  getBaseUrl: () => string;
  getToken: () => string | null;
  getRefreshToken?: () => string | null;
  onTokenRefreshed?: (accessToken: string, refreshToken: string) => void;
  onUnauthorized?: () => void;
}

export class ChatStreamService {
  private getBaseUrl: () => string;
  private getToken: () => string | null;
  private getRefreshToken?: () => string | null;
  private onTokenRefreshed?: (accessToken: string, refreshToken: string) => void;
  private onUnauthorized?: () => void;
  private refreshPromise: Promise<boolean> | null = null;

  constructor(config: ChatStreamServiceConfig) {
    this.getBaseUrl = () => config.getBaseUrl().replace(/\/$/, '');
    this.getToken = config.getToken;
    this.getRefreshToken = config.getRefreshToken;
    this.onTokenRefreshed = config.onTokenRefreshed;
    this.onUnauthorized = config.onUnauthorized;
  }

  /**
   * Envoie un message au backend en streaming SSE.
   * Retourne un AbortController pour annuler le stream.
   */
  sendMessage(request: ChatStreamRequest, callbacks: ChatStreamCallbacks): AbortController {
    const abortController = new AbortController();
    this.streamInternal(request, callbacks, abortController.signal).catch(
      reportRejection('envoi du message en streaming', true)
    );
    return abortController;
  }

  private async streamInternal(
    request: ChatStreamRequest,
    callbacks: ChatStreamCallbacks,
    signal: AbortSignal
  ): Promise<void> {
    const token = this.getToken();
    if (!token) {
      callbacks.onError(t('conversation.error.notConnected'));
      return;
    }

    const payload = {
      message: request.message,
      noteId: request.noteId,
      conversationId: request.conversationId,
      forceNew: request.forceNew || undefined,
      graphMode: request.graphMode || undefined,
      visibleNoteIds: request.visibleNoteIds?.length ? request.visibleNoteIds : undefined,
      lensMode: request.lensMode || undefined, // BUG-007 — active le tool concept_lens en M1
      // IMP-130 — langue de réponse ; sans ce champ, l'API retombe sur 'fr' (ai-chat.service.ts).
      outputLanguage: request.outputLanguage,
    };
    // BUG-821 — échanges précédents ; sans ce champ, l'API n'envoie au modèle que la question.
    // Les plus récents seulement, pour que le corps reste sous la limite de l'API (sinon 413).
    const history = request.history?.length ? fitHistoryToBodyBudget(payload, request.history) : [];

    let response: Response;
    try {
      response = await fetch(`${this.getBaseUrl()}/ai/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ...payload, history: history.length ? history : undefined }),
        signal,
      });
    } catch (error: unknown) {
      if (signal.aborted) return;
      if (error instanceof TypeError) {
        callbacks.onError(t('conversation.error.unreachable'));
      } else {
        callbacks.onError(error instanceof Error ? error.message : t('conversation.error.unknown'));
      }
      return;
    }

    if (response.status === 401) {
      const refreshed = await this.tryRefresh();
      if (refreshed && !signal.aborted) {
        return this.streamInternal(request, callbacks, signal);
      }
      this.onUnauthorized?.();
      callbacks.onError(t('conversation.error.sessionExpired'));
      return;
    }

    if (!response.ok) {
      let message = t('conversation.error.server', { status: response.status });
      try {
        const body: unknown = await response.json();
        // IMP-136 (CA6, CA9) — clé personnelle ou plafond anti-abus : message traduit
        const keyMessage = aiKeyErrorFromBody(body);
        if (keyMessage) message = keyMessage;
        else if (
          typeof body === 'object' &&
          body !== null &&
          'message' in body &&
          typeof body.message === 'string' &&
          body.message
        )
          message = body.message;
      } catch {
        // No JSON body
      }
      callbacks.onError(message);
      return;
    }

    if (!response.body) {
      callbacks.onError(t('conversation.error.noStream'));
      return;
    }

    // Pipeline SSE : ReadableStream -> TextDecoder -> EventSourceParser
    const eventStream = response.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new EventSourceParserStream());

    // Timeout premier token
    let receivedFirstEvent = false;
    const timeoutId = setTimeout(() => {
      if (!receivedFirstEvent && !signal.aborted) {
        callbacks.onError(t('conversation.error.timeout'));
        abortReader();
      }
    }, FIRST_TOKEN_TIMEOUT_MS);

    const reader = eventStream.getReader();
    const abortReader = (): void => {
      try {
        reader.cancel().catch(reportRejection('annulation du flux SSE'));
      } catch {
        // Already closed
      }
    };

    // Abort listener
    const onAbort = (): void => abortReader();
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || signal.aborted) break;

        if (!receivedFirstEvent) {
          receivedFirstEvent = true;
          clearTimeout(timeoutId);
        }

        let event: ChatStreamEvent;
        try {
          event = JSON.parse(value.data) as ChatStreamEvent;
        } catch {
          continue; // Skip malformed events
        }

        if (signal.aborted) break;

        switch (event.type) {
          case 'sources':
            if (event.data?.sources) {
              callbacks.onSources(event.data.sources);
            }
            // Mode Workbench : relayer les ragSources si présents (TS-001 EPIC-032)
            if (event.data?.graphUpdate?.ragSources) {
              callbacks.onGraphUpdate?.(event.data.graphUpdate.ragSources);
            }
            break;
          case 'graph_actions':
            // Mode Workbench : relayer les actions graphe (TS-003 EPIC-032)
            if (event.data?.graphActions) {
              callbacks.onGraphActions?.(event.data.graphActions);
            }
            break;
          case 'delta':
            if (event.data?.delta) {
              callbacks.onToken(event.data.delta);
            }
            break;
          case 'text_done':
            // BUG-007 — Signale la fin du texte LLM avant l'exécution du tool concept_lens.
            // Permet à l'UI d'afficher un indicateur "analyse en cours" pendant que le backend
            // termine l'inférence des concepts (peut prendre plusieurs secondes).
            callbacks.onTextDone?.();
            break;
          case 'stop':
            // BUG-008 — Relayer les données concept_lens si présentes (M1 lentille Concepts)
            // Normaliser le format SSE backend (concepts/inferredRelations) vers ConceptLensUpdatedPayload
            if (event.data?.graphUpdate?.conceptLens) {
              const normalized = normalizeSseConceptLens(event.data.graphUpdate.conceptLens);
              callbacks.onConceptLens?.(normalized);
            }
            callbacks.onDone({
              conversationId: event.data?.conversationId,
              usage: event.data?.usage,
              // US-001 EPIC-OBS-011 — relayer la réponse citée déjà émise par l'API
              // dans l'évènement `stop`, à l'identique (RG3 : aucune modif API).
              citations: event.data?.citations,
            });
            break;
          case 'error':
            callbacks.onError(
              aiKeyErrorFromBody(event) ?? event.error ?? t('conversation.error.unknownServer')
            );
            break;
          // 'start' event is acknowledged but no callback needed
        }
      }
    } catch {
      if (!signal.aborted) {
        callbacks.onError(t('conversation.error.connectionLost'));
      }
    } finally {
      clearTimeout(timeoutId);
      signal.removeEventListener('abort', onAbort);
    }
  }

  private async tryRefresh(): Promise<boolean> {
    const refreshToken = this.getRefreshToken?.();
    if (!refreshToken) return false;

    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = this.executeRefresh(refreshToken);
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async executeRefresh(refreshToken: string): Promise<boolean> {
    try {
      const response = await fetch(`${this.getBaseUrl()}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return false;
      const data = (await response.json()) as { accessToken: string; refreshToken: string };
      this.onTokenRefreshed?.(data.accessToken, data.refreshToken);
      return true;
    } catch {
      return false;
    }
  }
}
