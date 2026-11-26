/**
 * Types locaux pour l'onglet Évolution et le switch langue (EPIC-OBS-010 — US-006, US-002).
 * Dupliqués depuis les DTOs/services backend — zéro import @relinkia/*.
 *
 * Sources :
 *   - apps/api/src/modules/notes/notes.controller.ts (versions endpoint)
 *   - apps/api/src/modules/insights/insights.service.ts (InsightItem)
 *   - apps/api/src/modules/notes/notes.service.ts (getNoteEffectiveLanguage)
 */

// ─── Versions ──────────────────────────────────────────────────────────────

/** Un élément de version de note */
export interface NoteVersionItem {
  versionNumber: number;
  snapshotAt: string;
  wordCountBefore: number;
  wordCountAfter: number;
  hasContent: boolean;
  metadata: Record<string, unknown>;
}

/** Réponse de GET /api/notes/:id/versions */
export interface VersionsResponse {
  versions: NoteVersionItem[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

// ─── Insights ──────────────────────────────────────────────────────────────

export type InsightType = 'stagnation' | 'maturation' | 'connection' | 'consolidation';
export type InsightStatus = 'pending' | 'seen' | 'acted' | 'dismissed';

/** Un élément insight retourné par GET /insights */
export interface InsightItem {
  _id: string;
  noteId: string;
  type: InsightType;
  status: InsightStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Réponse de GET /insights/count */
export interface InsightsCountResponse {
  count: number;
}

/** Réponse de GET /insights — tableau direct */
export type InsightsResponse = InsightItem[];

// ─── Connexions count ────────────────────────────────────────────────────────

/** Réponse de GET /api/notes/:id/connections/count */
export interface ConnectionCountResponse {
  outgoing: number;
  incoming: number;
  total: number;
}

// ─── Freshness ───────────────────────────────────────────────────────────────

/** Réponse de GET /api/insights/freshness-stats */
export interface FreshnessStats {
  dormantes: number;
  pretes: number;
  total: number;
  hasData: boolean;
}

// ─── Version content ─────────────────────────────────────────────────────────

/** Contenu complet d'une version de note (nœuds Slate AST) */
export interface NoteVersionContent {
  versionNumber: number;
  snapshotAt: string;
  wordCountBefore: number;
  wordCountAfter: number;
  content: { version: number; nodes: unknown[] } | null;
  metadata: Record<string, unknown>;
}

/** Réponse de POST /api/notes/:id/versions/:vNum/restore */
export interface RestoreVersionResponse {
  note: unknown;
  restoredFromVersion: number;
}

// ─── Langue ────────────────────────────────────────────────────────────────

/** Réponse de GET /api/notes/:id/effective-language */
export interface EffectiveLanguageResponse {
  effectiveLanguage: 'fr' | 'en';
  detectedLanguage: 'fr' | 'en' | null;
  userLanguage: 'fr' | 'en' | null;
  isOverridden: boolean;
}
