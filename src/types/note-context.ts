/** Concept détecté dans une note (réponse API GET /notes/:id/concepts) */
export interface NoteConceptItem {
  _id: string;
  name: string;
  description?: string;
  aliases: string[];
  mentionCount: number;
  noteCount: number;
  mentionsInNote: number;
  confidence: number;
  origin: 'manual' | 'ai' | 'validated';
}

/** Réponse API GET /notes/:id/concepts */
export interface NoteConceptsResponse {
  items: NoteConceptItem[];
  total: number;
  conceptsExtractedAt?: Date | null; // US-001 EPIC-066
}

/** Source de la suggestion */
export type SuggestionMatchSource = 'graph' | 'semantic' | 'both';

/** Suggestion de connexion (réponse API GET /ai/suggestions/:noteId) */
export interface SuggestionItem {
  _id: string;
  title: string;
  relevanceScore: number;
  reason: string;
  sharedConcepts: Array<{ _id: string; name: string }>;
  matchSource: SuggestionMatchSource;
  excerpt?: string;
}

/** Réponse API GET /ai/suggestions/:noteId */
export interface SuggestionsResponse {
  items: SuggestionItem[];
  meta: {
    sourceNoteId: string;
    totalConcepts: number;
    totalCandidates: number;
    graphCount: number;
    semanticCount: number;
    hasEmbedding: boolean;
  };
}

/** État discriminé du contexte note */
export type NoteContextState =
  | { status: 'idle' }
  | { status: 'loading'; vaultPath: string }
  | {
      status: 'extracting';
      vaultPath: string;
      noteId: string;
      concepts: NoteConceptItem[];
      suggestions: SuggestionItem[];
      hasEmbedding: boolean;
      conceptsExtractedAt?: Date | null; // US-001 EPIC-066
    }
  | {
      status: 'loaded';
      vaultPath: string;
      noteId: string;
      concepts: NoteConceptItem[];
      suggestions: SuggestionItem[];
      hasEmbedding: boolean;
      conceptsExtractedAt?: Date | null; // US-001 EPIC-066
    }
  | { status: 'not-synced'; vaultPath: string }
  | { status: 'no-note' }
  | { status: 'not-connected' }
  | { status: 'error'; vaultPath: string; message: string };

export type NoteContextListener = (state: NoteContextState) => void;
