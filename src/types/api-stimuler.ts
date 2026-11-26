/**
 * Types locaux pour l'onglet Stimuler (EPIC-OBS-010 — US-005).
 * Dupliqués depuis les interfaces backend — zéro import @relinkia/*.
 *
 * Sources :
 *   - apps/api/src/modules/notes/interfaces/tensions.interface.ts
 *   - apps/api/src/modules/ai/interfaces/stimulation.interfaces.ts
 *   - apps/api/src/modules/discoveries/schemas/discovery.schema.ts
 */

// ─── Tensions ──────────────────────────────────────────────────────────────

/** Un élément de tension détectée dans la note */
export interface TensionResponseItem {
  _id: string;
  sourceNoteId: string;
  sourceNoteTitle: string;
  excerpt: string;
  clarifyingQuestion: null;
  confidence: number;
  createdAt: string;
}

/** Réponse de GET /api/notes/:id/tensions */
export interface TensionsResponse {
  items: TensionResponseItem[];
  total: number;
}

// ─── Stimulation ───────────────────────────────────────────────────────────

export interface SocraticBlockResult {
  question: string;
  verbatimQuote: string;
}

export interface AdvocateBlockResult {
  counterArgument: string;
}

export interface GapBlockResult {
  gaps: string[];
}

/** Résultat complet d'une stimulation (réponse cachée ou déclenchée) */
export interface StimulateResult {
  socratic: SocraticBlockResult | null;
  advocate: AdvocateBlockResult | null;
  gap: GapBlockResult | null;
  creditsUsed: number;
}

export type StimulateEventType = 'socratic' | 'advocate' | 'gap' | 'done' | 'error';

/** Événement SSE/streaming d'une stimulation en cours */
export interface StimulateStreamEvent {
  type: StimulateEventType;
  data?: SocraticBlockResult | AdvocateBlockResult | GapBlockResult | StimulateResult;
  error?: string;
}

// ─── Discoveries ───────────────────────────────────────────────────────────

export type DiscoveryStatus = 'new' | 'seen' | 'treated' | 'rejected_quality' | 'expired';

/** Un élément découverte retourné par GET /api/discoveries */
export interface DiscoveryItem {
  _id: string;
  noteId: string | null;
  patternType: string;
  narrative: string;
  entities: string[];
  relevanceScore: number;
  qualityScore: number;
  status: DiscoveryStatus;
  expiresAt: string | null;
  patternMeta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Réponse de GET /api/discoveries — tableau direct */
export type DiscoveriesResponse = DiscoveryItem[];
