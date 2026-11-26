/**
 * Types de réponse citée (CitedResponse) recopiés localement dans le plugin.
 *
 * ⚠️ ADR-OBS-010 — le plugin Obsidian n'importe JAMAIS `@relinkia/*`. Ces types
 * sont une copie fidèle du contrat backend, source canonique :
 *   libs/notes/types/src/schemas/chat.schema.ts
 *     → ChatCitationSegment / ChatCitedSource / ChatCitedResponse
 *
 * Le contrat est émis par l'API dans l'évènement SSE `stop` (RG3 : aucune
 * modification API requise) et persisté avec la conversation. La parité de ce
 * contrat web ↔ Obsidian est une zone sensible (ZONE-XSURF-01) : toute dérive
 * de forme ici casse silencieusement le rendu cité. Un test de contrat
 * (SPIKE-123) verrouille la forme sur une fixture d'évènement `stop`.
 *
 * US-001 EPIC-OBS-011 — Chat : citations inline et restitution au rechargement.
 */

/** Segment de texte avec les indices de sources citées (1-based, [SOURCE_N]). */
export interface ChatCitationSegment {
  text: string;
  citations: number[];
}

/** Source citée avec ses métadonnées. */
export interface ChatCitedSource {
  /** Indice 1-based correspondant au N dans [SOURCE_N]. */
  index: number;
  noteId: string;
  title: string;
  /** Chemin dans le vault (RG2 : résolution par chemin, à défaut par titre). */
  vaultPath?: string | null;
  rerankScore: number;
  /** Titre de la section source matchée (WS4 IMP-042, optionnel) — ancre `#section`. */
  sectionTitle?: string;
  /** Index 0-based de la section source dans la note (optionnel). */
  sectionIndex?: number;
}

/** Réponse IA enrichie avec citations parsées (injectée au stop event SSE). */
export interface ChatCitedResponse {
  segments: ChatCitationSegment[];
  sources: ChatCitedSource[];
  uncitedClaims: string[];
}
