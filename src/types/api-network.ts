/**
 * Types locaux pour l'onglet Réseau (EPIC-OBS-010 — US-004).
 * Dupliqués depuis les DTOs/services backend — zéro import @relinkia/*.
 *
 * Sources :
 *   - apps/api/src/modules/notes/notes.service.ts (getConnectionCount)
 *   - apps/api/src/modules/notes/connection-suggestion.service.ts (getSuggestionsForNote)
 */

/** Réponse de GET /api/notes/:id/connections/count */
export interface ConnectionsCountResponse {
  outgoing: number;
  incoming: number;
  total: number;
}

/** Un élément de suggestion de connexion */
export interface ConnectionSuggestionItem {
  targetNoteId: string;
  relationConfidence?: number;
  maturity: string;
}
