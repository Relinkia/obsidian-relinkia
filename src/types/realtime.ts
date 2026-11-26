import type { SuggestionItem } from './note-context';
import type { BisociationEdge } from '../graph/types/graph-types';

/**
 * Payload : concepts:extracting
 * Émis quand l'extraction IA démarre sur une note
 */
export interface ConceptExtractionStartPayload {
  noteId: string;
}

/**
 * Payload : concepts:extracted
 * Émis quand l'extraction est terminée (succès ou échec)
 */
export interface ConceptExtractionCompletedPayload {
  noteId: string;
  extractedCount: number;
  matchedCount: number;
  createdCount: number;
  skippedCount: number;
  totalTokens: number;
  durationMs: number;
  reason?: 'insufficient_credits' | 'extraction_failed';
  error?: string;
}

/**
 * Payload : concepts:merged
 * Émis après une fusion de concepts réussie
 */
export interface ConceptMergedPayload {
  survivorId: string;
  survivorName: string;
  absorbedId: string;
  absorbedName: string;
  transferredMentionsCount: number;
}

/**
 * Payload : notes:batch_synced
 * Émis après un batch sync Obsidian
 */
export interface NotesBatchSyncedPayload {
  noteIds: string[];
  created: number;
  updated: number;
  deleted: number;
  source: 'obsidian-sync';
}

/**
 * Payload : suggestions:connections
 * Émis après extraction de concepts réussie (TS-002)
 */
export interface SuggestionsConnectionsPayload {
  noteId: string;
  suggestions: SuggestionItem[];
  timestamp: string;
}

/**
 * Payload : embeddings:ready
 * Émis après indexation vectorielle réussie (TS-003)
 */
export interface EmbeddingsReadyPayload {
  noteId: string;
  indexingStatus: 'indexed';
  timestamp: string;
}

/**
 * Payload : cluster-maturity:computed
 * Émis après calcul de maturité des clusters (TS-005 / TS-007 EPIC-037)
 */
export interface ClusterMaturityComputedPayload {
  clusters: Array<{
    nodeIds: string[];
    badge: 'mature' | 'in_progress' | 'immature';
    score: number;
  }>;
  jobId?: string;
}

/**
 * Payload : onboarding:progress
 * Émis après chaque batch d'indexation (rate-limité 5s), métriques absolues
 * @see US-002 EPIC-039
 */
export interface OnboardingProgressPayload {
  /** Nombre de notes indexées (absolu) */
  indexed: number;
  /** Nombre total de notes */
  total: number;
  /** Nombre de notes prioritaires indexées (approximation) */
  priorityIndexed: number;
  /** Nombre total de notes prioritaires */
  priorityTotal: number;
  /** Pourcentage d'avancement (0-100) */
  percent: number;
  /** ETA estimé en secondes (null si inconnu) */
  etaSeconds: number | null;
}

/**
 * Payload : onboarding:workbench-ready
 * Émis une seule fois quand les notes prioritaires sont indexées
 * @see US-002 EPIC-039
 */
export interface OnboardingWorkbenchReadyPayload {
  priorityIndexed: number;
  priorityTotal: number;
}

/**
 * Payload : onboarding:complete
 * Émis une seule fois quand toutes les notes sont indexées
 * @see US-002 EPIC-039
 */
export interface OnboardingCompletePayload {
  indexed: number;
  total: number;
  durationSeconds: number;
}

/**
 * Payload : bisociation:created
 * Émis quand une nouvelle bisociation est créée par l'IA (TS-001 EPIC-OBS-009)
 */
export interface BisociationCreatedPayload {
  bisociation: BisociationEdge;
}

/**
 * Payload : concept_lens:update
 * Émis quand la lentille d'affichage M1 est mise à jour (TS-002 EPIC-OBS-009)
 */
export interface ConceptLensUpdatePayload {
  /** Lentille active : 'notes' (vue notes) ou 'concepts' (vue concepts inférés) */
  lens: 'notes' | 'concepts';
  /** Données optionnelles pour le rendu de la lentille Concepts */
  data?: {
    /** IDs des nœuds concepts à afficher en lentille Concepts */
    conceptNodeIds?: string[];
    /** Arêtes inférées entre concepts pour la lentille Concepts */
    inferredEdges?: Array<{ source: string; target: string; strength: number }>;
  };
}

/**
 * Payload : concept_lens:updated
 * Émis après chaque échange conversationnel (TS-007 EPIC-OBS-009).
 * Contient les nœuds concepts et relations inférées de l'échange courant.
 * Distinct de `concept_lens:update` (TS-002) qui gère le bascul Notes↔Concepts.
 */
export interface ConceptLensUpdatedPayload {
  /** IDs de concepts détectés dans cet échange */
  conceptNodes: Array<{
    id: string;
    label: string;
    sourceNoteIds: string[];
    isNew: boolean;
  }>;
  /** Relations inférées entre concepts détectées dans cet échange */
  inferredEdges: Array<{
    source: string;
    target: string;
    type: string;
    justification: string;
    isInferred: boolean;
  }>;
  /** ID de session conversationnelle (utilisé pour les appels API de validation) */
  sessionId: string | null;
}

/**
 * Payload : duplicates:scanning
 * Émis quand le scan de doublons démarre (US-002 EPIC-OBS-009)
 */
export interface DuplicateScanningPayload {
  jobId: string;
  status: 'scanning';
}

/**
 * Paire de notes identifiées comme doublons sémantiques (US-002 EPIC-OBS-009)
 * Aligné sur le contrat serveur : DuplicatesDetectedEvent.pairs (@see gateway.types.ts)
 */
export interface DuplicatePair {
  noteAId: string;
  noteBId: string;
  score: number;
}

/**
 * Payload : duplicates:detected
 * Émis quand le scan de doublons est terminé (US-002 EPIC-OBS-009)
 */
export interface DuplicatesDetectedPayload {
  pairs: DuplicatePair[];
  jobId: string;
}

/**
 * Payload : import:finalized
 * Émis par ObsidianImportJobService.finalizeJob() quand le job Obsidian est terminal.
 * @see IMP-011
 */
export interface ImportFinalizedPayload {
  jobId: string;
  status: 'done' | 'partial' | 'failed';
  notesCreated: number;
  notesIndexed: number;
  notesFailed: number;
  connectionsFound: number;
  conceptsExtracted: number;
  durationSec: number | null;
  errorMessage?: string;
}

/**
 * Payload : discovery:created
 * Émis quand une nouvelle découverte est générée par l'IA (TS-001 EPIC-058)
 */
export interface DiscoveryCreatedPayload {
  id: string;
  pattern: string;
  narrative: string;
  entities: Array<{ id: string; label: string; noteId?: string }>;
  noteIds: string[];
}

/**
 * Payload : discovery:state-changed
 * Émis quand l'état d'une découverte est modifié (TS-001 EPIC-058)
 */
export interface DiscoveryStateChangedPayload {
  id: string;
  state: 'new' | 'seen' | 'treated' | 'dismissed';
}

/**
 * Map of all WebSocket event names to their payload types.
 * IMP-041 T5 — règle : chaque entrée ↔ un handler .on() réel dans le plugin.
 * Entrées retirées (jamais émises côté serveur ou jamais abonnées) :
 *   - bisociation:created, concept_lens:update, concept_lens:updated (ZONE-WIRE-01)
 *   - notes:batch_synced, onboarding:workbench-ready, onboarding:complete (aucun .on())
 *   - discovery:created, discovery:state-changed (aucun .on())
 */
export interface RealtimeEventMap {
  'concepts:extracting': ConceptExtractionStartPayload;
  'concepts:extracted': ConceptExtractionCompletedPayload;
  'concepts:merged': ConceptMergedPayload;
  'suggestions:connections': SuggestionsConnectionsPayload;
  'embeddings:ready': EmbeddingsReadyPayload;
  /** Maturité des clusters calculée (TS-007 EPIC-037) */
  'cluster-maturity:computed': ClusterMaturityComputedPayload;
  /** Progression de l'indexation initiale (US-002 EPIC-039) */
  'onboarding:progress': OnboardingProgressPayload;
  /** Import Obsidian finalisé — récapitulatif complet (IMP-011) */
  'import:finalized': ImportFinalizedPayload;
  /** Scan de doublons sémantiques démarré (US-002 EPIC-OBS-009) */
  'duplicates:scanning': DuplicateScanningPayload;
  /** Doublons sémantiques détectés (US-002 EPIC-OBS-009) */
  'duplicates:detected': DuplicatesDetectedPayload;
}
