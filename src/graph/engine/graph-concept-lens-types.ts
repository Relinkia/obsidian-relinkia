// Source: nouveau fichier — TS-007 EPIC-OBS-009
// Types partagés pour l'infrastructure de données lentille Concepts du plugin Obsidian

/**
 * Nœud concept accumulé dans la lentille Concepts.
 * Dédupliqué par `id` lors de l'accumulation multi-échange.
 *
 * @see TS-007 EPIC-OBS-009
 */
export interface ConceptNode {
  /** Identifiant unique du concept */
  id: string;
  /** Libellé du concept */
  label: string;
  /** IDs des notes sources ayant mentionné ce concept */
  sourceNoteIds: string[];
  /** Indique si ce concept est nouveau dans cet échange */
  isNew: boolean;
}

/**
 * Relation inférée entre deux concepts.
 * Dédupliquée par `source + target + type` lors de l'accumulation multi-échange.
 *
 * @see TS-007 EPIC-OBS-009
 */
export interface InferredEdge {
  /** ID du concept source */
  source: string;
  /** ID du concept cible */
  target: string;
  /** Type de relation inférée (ex: 'supports', 'contradicts', 'extends') */
  type: string;
  /** Justification textuelle de la relation inférée par l'IA */
  justification: string;
  /** Toujours true — marqueur de type pour le rendu conditionnel */
  isInferred: boolean;
}

/**
 * Données complètes de la lentille Concepts accumulées dans graph-view.
 * Passées au GraphEngine via `updateConceptLensData()`.
 *
 * @see TS-007 EPIC-OBS-009
 */
export interface ConceptLensData {
  /** Nœuds concepts accumulés (dédupliqués par id) */
  conceptNodes: ConceptNode[];
  /** Relations inférées accumulées (dédupliquées par source+target+type) */
  inferredEdges: InferredEdge[];
  /** ID de session courante pour les appels API de validation (null si aucune session) */
  sessionId: string | null;
}
