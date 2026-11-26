/**
 * Types locaux pour l'onglet Découvertes (EPIC-058 — US-001).
 * Dupliqués depuis les interfaces backend EPIC-051.
 *
 * Sources :
 *   - apps/api/src/modules/discoveries/schemas/discovery.schema.ts
 *   - apps/api/src/modules/discoveries/interfaces/discovery.interface.ts
 */
import { t, type PlainKey } from '../i18n';

// ─── Entités ───────────────────────────────────────────────────────────────

/** Entité enrichie avec noteId optionnel pour linking (forme objet, conservée pour compatibilité) */
export interface DiscoveryEntity {
  id: string;
  label: string;
  noteId?: string;
}

// ─── Statuts ───────────────────────────────────────────────────────────────

/** Statuts actifs affichables dans l'onglet (CA1 : new + seen) */
export type DiscoveryActiveStatus = 'new' | 'seen';

/** Tous les statuts possibles (incluant terminal : treated, dismissed) */
export type DiscoveryFullStatus = 'new' | 'seen' | 'treated' | 'dismissed';

// ─── Items API ─────────────────────────────────────────────────────────────

/**
 * Découverte complète retournée par GET /api/discoveries (EPIC-051).
 * Correspond à la réponse DTO de l'API backend.
 */
export interface DiscoveryItemFull {
  _id: string;
  noteId: string | null;
  patternType: string;
  narrative: string;
  /**
   * BUG-817 : l'API renvoie des chaînes (schéma `entities: string[]` — identifiants de notes, de
   * concepts ou textes selon le type de découverte) ; la forme objet reste acceptée.
   */
  entities: Array<string | DiscoveryEntity>;
  status: DiscoveryFullStatus;
  createdAt: string;
  /** Score de pertinence retourné par l'API — utilisé pour sélectionner la meilleure découverte (CA1 EPIC-059/US-002). */
  relevanceScore?: number;
}

// ─── Pattern labels ────────────────────────────────────────────────────────

/**
 * Libellés des patterns de découverte : CLÉS i18n (TS-003 EPIC-OBS-006, glossaire § 4), traduites
 * à l'affichage par `patternLabel()` (OBJ-8 : jamais de `t()` au niveau du module).
 * Types synchronisés avec PATTERN_TYPE_LABELS de libs/notes/data-access/src/api/discoveries.api.ts
 * BUG-038 : corrigé — types français API (pas types anglais inventés)
 */
export const PATTERN_LABEL_KEYS: Record<string, PlainKey> = {
  tension_precoce: 'discoveries.pattern.tension_precoce',
  contradiction_inapercue: 'discoveries.pattern.contradiction_inapercue',
  rappel_tension: 'discoveries.pattern.rappel_tension',
  evolution_contradiction: 'discoveries.pattern.evolution_contradiction',
  evolution_pivot: 'discoveries.pattern.evolution_pivot',
  temporal_cluster: 'discoveries.pattern.temporal_cluster',
  voisinage_intellectuel: 'discoveries.pattern.voisinage_intellectuel',
  concept_manquant: 'discoveries.pattern.concept_manquant',
  question_dormante: 'discoveries.pattern.question_dormante',
  le_pont: 'discoveries.pattern.le_pont',
  concept_emergent: 'discoveries.pattern.concept_emergent',
  retour_fertile: 'discoveries.pattern.retour_fertile',
  conceptual_bridge: 'discoveries.pattern.conceptual_bridge',
  analogical_insight: 'discoveries.pattern.analogical_insight',
  missing_link: 'discoveries.pattern.missing_link',
  knowledge_gap: 'discoveries.pattern.knowledge_gap',
};

/** Libellé traduit d'un type de découverte ; un type inconnu de l'API s'affiche tel quel. */
export function patternLabel(patternType: string): string {
  const key = PATTERN_LABEL_KEYS[patternType];
  return key ? t(key) : patternType;
}

// ─── Filtres découvertes (US-002 EPIC-060) ─────────────────────────────────

/**
 * Clés des filtres chips. 'all' = aucun filtre.
 * BUG-038 : corrigé — clés françaises API
 */
export type DiscoveryFilter =
  | 'all'
  | 'tension_precoce'
  | 'concept_emergent'
  | 'question_dormante'
  | 'voisinage_intellectuel'
  | 'temporal_cluster';

/** Définition des 6 chips de la barre de filtres (US-002). */
export const FILTER_CHIPS: Array<{ key: DiscoveryFilter; labelKey: PlainKey }> = [
  { key: 'all', labelKey: 'discoveries.filter.all' },
  { key: 'tension_precoce', labelKey: 'discoveries.filter.tension' },
  { key: 'concept_emergent', labelKey: 'discoveries.filter.concept' },
  { key: 'question_dormante', labelKey: 'discoveries.filter.question' },
  { key: 'voisinage_intellectuel', labelKey: 'discoveries.filter.neighbors' },
  { key: 'temporal_cluster', labelKey: 'discoveries.filter.cluster' },
];

// ─── Icônes Lucide par patternType (US-003 CA1) ────────────────────────────

/**
 * BUG-038 : corrigé — clés françaises API
 */
export const PATTERN_ICONS: Record<string, string> = {
  tension_precoce: 'zap',
  contradiction_inapercue: 'zap',
  rappel_tension: 'zap',
  evolution_contradiction: 'zap',
  evolution_pivot: 'git-branch',
  concept_emergent: 'circle-help',
  concept_manquant: 'circle-help',
  conceptual_bridge: 'circle-help',
  analogical_insight: 'circle-help',
  missing_link: 'circle-help',
  knowledge_gap: 'circle-help',
  question_dormante: 'message-circle-question',
  voisinage_intellectuel: 'network',
  retour_fertile: 'network',
  le_pont: 'network',
  temporal_cluster: 'layers',
};

// ─── Variables CSS couleur par patternType (US-003 CA1) ─────────────────────

/**
 * BUG-038 : corrigé — clés françaises API
 */
export const PATTERN_CSS_VARS: Record<string, string> = {
  // TS-004 EPIC-OBS-006 : tensions en ambre via la variable du plugin (défaut --color-orange,
  // surchargeable par un thème ou un snippet).
  tension_precoce: '--rlk-tension-color',
  contradiction_inapercue: '--rlk-tension-color',
  rappel_tension: '--rlk-tension-color',
  evolution_contradiction: '--rlk-tension-color',
  evolution_pivot: '--color-blue',
  concept_emergent: '--color-blue',
  concept_manquant: '--color-blue',
  conceptual_bridge: '--color-blue',
  analogical_insight: '--color-blue',
  missing_link: '--color-blue',
  knowledge_gap: '--color-blue',
  question_dormante: '--color-purple',
  voisinage_intellectuel: '--color-green',
  retour_fertile: '--color-green',
  le_pont: '--color-green',
  temporal_cluster: '--color-yellow',
};

// ─── Libellé bouton CTA par patternType (US-003 CA4) ────────────────────────

/**
 * BUG-038 : corrigé — clés françaises API
 */
export const PATTERN_CTA_LABEL_KEYS: Record<string, PlainKey> = {
  tension_precoce: 'discoveries.cta.resolve',
  contradiction_inapercue: 'discoveries.cta.resolve',
  rappel_tension: 'discoveries.cta.decide',
  evolution_contradiction: 'discoveries.cta.explore',
  evolution_pivot: 'discoveries.cta.explore',
  concept_emergent: 'discoveries.cta.process',
  concept_manquant: 'discoveries.cta.process',
  conceptual_bridge: 'discoveries.cta.process',
  analogical_insight: 'discoveries.cta.process',
  missing_link: 'discoveries.cta.process',
  knowledge_gap: 'discoveries.cta.process',
  question_dormante: 'common.validate',
  voisinage_intellectuel: 'common.validate',
  retour_fertile: 'common.validate',
  le_pont: 'common.validate',
  temporal_cluster: 'discoveries.cta.process',
};

// ─── Tri découvertes (US-006 EPIC-060) ─────────────────────────────────────

/** Clés de tri des découvertes actives. */
export type DiscoverySort = 'relevance' | 'recent' | 'oldest' | 'type';

/** Options du menu de tri (CA2 — 4 entrées). */
export const SORT_OPTIONS: Array<{ key: DiscoverySort; labelKey: PlainKey }> = [
  { key: 'relevance', labelKey: 'discoveries.sort.relevance' },
  { key: 'recent', labelKey: 'discoveries.sort.recent' },
  { key: 'oldest', labelKey: 'discoveries.sort.oldest' },
  { key: 'type', labelKey: 'discoveries.sort.type' },
];
