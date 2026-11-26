// Source: libs/graph/ui/src/renderers/types.ts
// Derniere synchronisation: 2026-03-07
// Adaptations: imports locaux, pas de GraphDisplayMode,
//              source/target toujours string dans ForceGraphLink

import type {
  GraphNoteType,
  ThemeColors,
  GraphEdgeCategory,
  ArgumentativeRole,
} from '../types/graph-types';

/**
 * Noeud augmente avec les proprietes d3-force (positions x/y).
 * Utilise par les renderers Canvas et par la simulation d3-force.
 */
export interface ForceGraphNode {
  id: string;
  type: 'note' | 'concept';
  label: string;
  connectionCount: number;
  // Proprietes note-specific
  noteType?: GraphNoteType;
  // Proprietes concept-specific
  aliases?: string[];
  /** Score de confiance IA (1.0 = valide, <1.0 = detecte par l'IA) */
  confidence?: number;
  /** Nombre de notes mentionnant ce concept */
  mentionCount?: number;
  // Proprietes d3-force (assignees par la simulation)
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number;
  fy?: number;
  // Index signature pour les proprietes d'animation runtime
  [others: string]: unknown;
}

/**
 * Options de rendu passees aux fonctions de dessin des noeuds Canvas.
 */
export interface NodeRenderOptions {
  /** Couleurs du design system */
  colors: ThemeColors;
  /** ID du noeud selectionne */
  selectedNodeId: string | null;
  /** ID du noeud central (graphe local) */
  centerNodeId: string | null;
  /** Set des noeuds en surbrillance (hover) */
  highlightNodes: Set<string>;
  /** Le hover est actif (un noeud est survole) */
  isHoverActive: boolean;
  /** Multiplicateur de taille des noeuds (slider R2, defaut 1.0) */
  nodeSizeMultiplier: number;
  /** Couleur de groupe resolue pour chaque noeud (id → hex) (R6) */
  nodeGroupColors: Map<string, string>;
  /** Set des IDs de noeuds qui ont des enfants (pour indicateur +/- en mode arbre) */
  expandableNodes: Set<string>;
  /** Set des IDs de noeuds collapses (pour afficher + au lieu de - en mode arbre) */
  collapsedNodes: Set<string>;
  /** Set des IDs sélectionnés en mode M3 (anneau amber distinctif) — US-012 EPIC-OBS-009 */
  m3SelectedNodeIds?: Set<string>;
}

/**
 * Lien augmente avec les proprietes de style.
 * source/target sont toujours des string (IDs) dans le plugin
 * car le moteur graphe gere la resolution des positions.
 */
export interface ForceGraphLink {
  source: string;
  target: string;
  edgeType:
    | 'wikilink'
    | 'concept_mention'
    | 'concept_relation'
    | 'semantic_similarity'
    | 'bisociation' // TS-006 EPIC-037
    | 'duplicate' // US-002 EPIC-OBS-009
    | 'inferred_relation' // TS-003 EPIC-OBS-009
    | 'argumentative'; // US-001 EPIC-026 — arêtes ArgumentativeForceLink passées à setData
  relationType?: string;
  conceptRelationType?: string;
  /** Maturite du lien (wikilinks uniquement) */
  maturity?: string;
  label?: string;
  /** Categorie structurelle de l'arete */
  category?: GraphEdgeCategory;
  // ─── Champs bisociation (TS-006 EPIC-037) ─────────────────
  /** Justification IA de la bisociation (max 120 chars tronqués) */
  rationale?: string;
  /** Score de confiance IA (0-1) — nommé bisociationConfidence pour éviter le clash avec ConceptGraphNode.confidence */
  bisociationConfidence?: number;
  /** Statut du cycle de vie de la bisociation */
  bisociationStatus?: 'pending' | 'confirmed' | 'rejected';
  /** _id MongoDB de la bisociation (pour les appels PATCH) */
  bisociationId?: string;
  // Index signature pour compatibilite
  [others: string]: unknown;
}

/**
 * Lien argumentatif (Toulmin) augmenté pour le moteur de rendu.
 * Gardé séparé de ForceGraphLink pour ne pas polluer l'union sémantique.
 * @see US-001 EPIC-026
 */
export interface ArgumentativeForceLink {
  source: string;
  target: string;
  edgeType: 'argumentative';
  argumentRole: ArgumentativeRole;
  confidence: number;
  context?: string;
  createdBy: 'ai' | 'user';
  category: 'note-note';
  // Index signature pour compatibilite d3-force
  [others: string]: unknown;
}

/**
 * Options de rendu pour les liens.
 */
export interface LinkRenderOptions {
  colors: ThemeColors;
  highlightLinks: Set<ForceGraphLink>;
  isHoverActive: boolean;
  /** Set de cles "source->target" des liens en animation pulse (R5) */
  pulsingLinks?: Set<string>;
  /** Timestamp courant pour l'animation pulsante des arêtes bisociation (TS-006 EPIC-037) */
  bisociationPulseTimestamp?: number;
}

// ─── Bisociation Link Type (TS-006 EPIC-037) ──────────────────

/**
 * Alias de type pour les liens bisociation dans le renderer.
 * Exporté pour le BisociationValidationPopover (T9).
 * @see TS-006 EPIC-037
 */
export type BisociationForceLink = ForceGraphLink & {
  edgeType: 'bisociation';
  rationale: string;
  bisociationConfidence: number;
  bisociationStatus: 'pending' | 'confirmed' | 'rejected';
  bisociationId: string;
};

// ─── Duplicate Link Type (US-002 EPIC-OBS-009) ────────────────

/**
 * Alias de type pour les liens duplicate dans le renderer.
 * Exporté pour DuplicateActionPopover.
 * @see US-002 EPIC-OBS-009
 */
export type DuplicateForceLink = ForceGraphLink & {
  edgeType: 'duplicate';
  /** Score de similarité cosine (0-1) */
  similarity: number;
  /** _id MongoDB de la paire duplicate (pour POST dismiss) */
  duplicatePairId: string;
};

// ─── Inferred Relation Link Type (TS-003 EPIC-OBS-009) ────────

/**
 * Alias de type pour les liens de relations inférées entre concepts (lentille Concepts).
 * Affiché en arête pointillée. Exporté pour InferredRelationActionPopover.
 * @see TS-003 EPIC-OBS-009
 */
export type InferredRelationForceLink = ForceGraphLink & {
  edgeType: 'inferred_relation';
  /** ID du concept source */
  sourceConceptId: string;
  /** ID du concept cible */
  targetConceptId: string;
  /** Score de force de la relation inférée (0-1) */
  strength: number;
  /** Type de relation inférée (broader, narrower, related, opposite) — IMP-018 */
  conceptRelationType?: string;
  /** Justification textuelle de la relation inférée par l'IA — IMP-018 */
  justification?: string;
};
