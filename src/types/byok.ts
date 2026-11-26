/**
 * Types BYOK (Bring Your Own Key) — EPIC-OBS-008
 *
 * Ces types correspondent exactement aux contrats des endpoints backend :
 * - GET /api/byok/status → ByokStatusResponse
 * - PUT /api/byok/keys/:provider → ByokStatusResponse
 * - DELETE /api/byok/keys/:provider → ByokStatusResponse
 *
 * @see BYOKController (relinkia-v2/apps/api/src/modules/byok/byok.controller.ts)
 * @see SPIKE-052 — décision d'aligner le plugin sur les endpoints existants
 */

/** Fournisseurs connus du système BYOK (seule la clé Anthropic sert les gestes IA — IMP-136) */
export type ByokProvider = 'anthropic' | 'cohere' | 'voyageai';

/** Statut d'une clé BYOK — jamais la valeur, uniquement le statut */
export type ByokKeyStatus = 'configured' | 'not_set';

/**
 * Réponse de GET /api/byok/status
 * Correspond exactement à ByokStatusDto du backend.
 * Les clés réelles ne sont JAMAIS retournées par l'API.
 */
export interface ByokStatusResponse {
  /** Statut de la clé Anthropic */
  anthropic: ByokKeyStatus;
  /** Statut de la clé Voyage AI */
  voyageai: ByokKeyStatus;
  /** Statut de la clé Cohere */
  cohere: ByokKeyStatus;
  /** true si au moins une clé est configurée — active le bypass crédits */
  isByok: boolean;
}
