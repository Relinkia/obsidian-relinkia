import type { GraphAction } from '../graph/types/graph-types';
import type { ConceptLensUpdatedPayload } from './realtime'; // BUG-008
import type { ChatCitedResponse } from './chat-citations'; // US-001 EPIC-OBS-011

/**
 * Format wire SSE du backend pour le champ `graphUpdate.conceptLens`.
 * Distinct de ConceptLensUpdatedPayload (format WebSocket/interne).
 * La normalisation est effectuée dans chat-stream-service.ts.
 */
export interface SseConceptLensPayload {
  concepts: Array<{
    name: string;
    isNew: boolean;
    sourceNoteIds: string[];
  }>;
  inferredRelations: Array<{
    sourceConceptName: string;
    targetConceptName: string;
    relationType: string;
    confidence?: number;
    justification: string;
  }>;
}

/**
 * Source citee par l'IA dans sa reponse streaming.
 */
export interface StreamChatSource {
  noteId: string;
  title: string;
  /** Chemin dans le vault Obsidian (absent pour les notes externes) */
  vaultPath?: string;
}

/**
 * Evenement SSE du stream chat.
 * Aligne sur ChatStreamEvent du backend.
 */
export interface ChatStreamEvent {
  type: 'sources' | 'start' | 'delta' | 'text_done' | 'stop' | 'error' | 'graph_actions'; // BUG-007 ajout text_done
  data?: {
    sources?: StreamChatSource[];
    /** Mise à jour graphe retournée par le backend (TS-001 EPIC-032) */
    graphUpdate?: {
      /** IDs de notes sélectionnées par le RAG pour le mode Workbench */
      ragSources?: string[];
      /** Données concept_lens retournées en M1 lentille Concepts (BUG-008) */
      conceptLens?: SseConceptLensPayload;
    };
    /** Actions graphe retournées par le backend (TS-003 EPIC-032) */
    graphActions?: GraphAction[];
    model?: string;
    delta?: string;
    usage?: { inputTokens: number; outputTokens: number };
    stopReason?: string;
    conversationId?: string;
    /** US-001 EPIC-OBS-011 — réponse citée injectée dans l'évènement `stop`. */
    citations?: ChatCitedResponse;
  };
  error?: string;
}

/**
 * Parametres pour envoyer un message en streaming.
 */
export interface ChatStreamRequest {
  message: string;
  noteId?: string;
  conversationId?: string;
  forceNew?: boolean;
  /** Indique que le chat est en mode Workbench graphe (TS-005 EPIC-032) */
  graphMode?: boolean;
  /** IDs des notes visibles dans le graphe pour le contexte Workbench (TS-005 EPIC-032) */
  visibleNoteIds?: string[];
  /** Mode de lentille en M1 Workbench. 'concepts' active le tool concept_lens côté backend. (BUG-007) */
  lensMode?: 'notes' | 'concepts';
  /**
   * Langue de réponse (US-002 EPIC-OBS-010). Toujours renseignée par l'onglet Conversation :
   * choix explicite, ou langue de l'interface en mode auto (IMP-130). Absente, l'API répond en 'fr'.
   */
  outputLanguage?: 'fr' | 'en';
  /**
   * BUG-821 — Échanges précédents de la conversation affichée (rôle + texte), comme le web.
   * Sans ce champ, l'API ne transmet au modèle que la question courante.
   */
  history?: ChatHistoryEntry[];
}

/**
 * Message précédent envoyé dans `history` (contrat `ChatMessageDtoSchema.history` de l'API).
 */
export interface ChatHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Donnees transmises par le callback onDone.
 */
export interface ChatStreamDoneData {
  conversationId?: string;
  usage?: { inputTokens: number; outputTokens: number };
  /** US-001 EPIC-OBS-011 — citations relayées en fin de flux (CA1). */
  citations?: ChatCitedResponse;
}

/**
 * Callbacks pour les evenements du stream chat.
 */
export interface ChatStreamCallbacks {
  onToken: (token: string) => void;
  onSources: (sources: StreamChatSource[]) => void;
  onDone: (data: ChatStreamDoneData) => void;
  onError: (error: string) => void;
  /** Reçoit les IDs de notes RAG en mode Workbench (TS-005 EPIC-032) */
  onGraphUpdate?: (ragSources: string[]) => void;
  /** Reçoit les actions graphe en mode Workbench (TS-005 EPIC-032) */
  onGraphActions?: (actions: GraphAction[]) => void;
  /** Reçoit les données concept_lens en mode M1 Workbench (BUG-008) */
  onConceptLens?: (data: ConceptLensUpdatedPayload) => void;
  /**
   * Signale la fin du texte LLM — le backend peut encore exécuter des tools
   * (ex: concept_lens) avant d'émettre `stop`. Permet d'afficher un indicateur
   * "analyse en cours" côté UI.
   */
  onTextDone?: () => void;
}

/**
 * Message dans le fil de conversation.
 */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: StreamChatSource[];
  /** US-001 EPIC-OBS-011 — réponse citée (assistant). Restituée au rechargement (CA5). */
  citations?: ChatCitedResponse;
}
