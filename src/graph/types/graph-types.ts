// Source: apps/api/src/modules/graph/types/graph-response.types.ts
//         libs/graph/ui/src/hooks/useThemeColors.ts
//         libs/graph/types/src/schemas/*.ts
// Derniere synchronisation: 2026-03-07
// Adaptations: Zod elimine, interfaces TS pures uniquement

import type { ConceptRelationType } from '../../types/concepts';
import { t, type PlainKey } from '../../i18n';

// ─── Node Types ──────────────────────────────────────────────

/** Types de notes Zettelkasten */
export type GraphNoteType =
  | 'fleeting'
  | 'literature'
  | 'permanent'
  | 'index'
  | 'project'
  | 'synthesis'
  | 'question';

/** Types de noeuds dans le graphe */
export type GraphNodeType = 'note' | 'concept';

/** Noeud de type "note" dans le graphe */
export interface NoteGraphNode {
  id: string;
  type: 'note';
  label: string;
  noteType: GraphNoteType;
  connectionCount: number;
  /** ISO date du dernier accès à la note (optionnel) — US-003 EPIC-OBS-009 */
  lastAccessedAt?: string;
  /** Date de composition de la note (ISO 8601, null si absente) — EPIC-069 US-001 */
  compositionDate?: string | null;
}

/** Noeud de type "concept" dans le graphe */
export interface ConceptGraphNode {
  id: string;
  type: 'concept';
  label: string;
  aliases: string[];
  connectionCount: number;
  /** Score de confiance IA (1.0 = valide par l'utilisateur, <1.0 = detecte par l'IA) */
  confidence: number;
  /** Nombre de notes mentionnant ce concept */
  mentionCount: number;
}

/** Union de tous les types de noeuds */
export type GraphNode = NoteGraphNode | ConceptGraphNode;

// ─── Edge Types ──────────────────────────────────────────────

/** Types de relation semantique entre notes */
export type GraphRelationType =
  | 'deepening'
  | 'example'
  | 'definition'
  | 'tension'
  | 'source'
  | 'inspiration'
  | 'question';

/** Re-export depuis concepts.ts (broader, narrower, related, opposite) */
export type { ConceptRelationType };

/** Types structurels d'aretes */
export type GraphEdgeType =
  | 'wikilink'
  | 'concept_mention'
  | 'concept_relation'
  | 'semantic_similarity'
  | 'bisociation'; // TS-006 EPIC-037

/** Categories structurelles d'aretes dans le graphe */
export type GraphEdgeCategory = 'note-note' | 'note-concept' | 'concept-concept';

/** Arete de type "wikilink" (note -> note) */
export interface WikilinkEdge {
  id: string;
  edgeType: 'wikilink';
  source: string;
  target: string;
  relationType?: GraphRelationType;
  maturity?: string;
  label?: string;
  category: 'note-note';
}

/** Arete de type "concept_mention" (note -> concept) */
export interface ConceptMentionEdge {
  id: string;
  edgeType: 'concept_mention';
  source: string;
  target: string;
  label?: string;
  category: 'note-concept';
}

/** Arete de type "concept_relation" (concept -> concept) */
export interface ConceptRelationEdge {
  id: string;
  edgeType: 'concept_relation';
  source: string;
  target: string;
  relationType: ConceptRelationType;
  strength?: number;
  label?: string;
  category: 'concept-concept';
}

/** Union de tous les types d'aretes */
export type GraphEdge =
  | WikilinkEdge
  | ConceptMentionEdge
  | ConceptRelationEdge
  | BisociationEdge
  | DuplicateEdge;

// ─── Duplicate Types (US-002 EPIC-OBS-009) ───────────────────

/**
 * Arête de doublon sémantique (orange).
 * Reçue via l'event WebSocket 'duplicates:detected'.
 * @see US-002 EPIC-OBS-009
 */
export interface DuplicateEdge {
  id: string;
  edgeType: 'duplicate';
  source: string;
  target: string;
  similarity: number;
  duplicatePairId: string;
  category: 'note-note';
}

// ─── Bisociation Types (TS-006 EPIC-037) ─────────────────────

/**
 * Statut du cycle de vie d'une bisociation.
 * @see TS-006 EPIC-037
 */
export type BisociationStatus = 'pending' | 'confirmed' | 'rejected';

/**
 * Arête de bisociation inter-domaines (plugin Obsidian).
 * Reçue via l'event SSE 'bisociations' ou GET /api/graph/bisociations.
 * @see TS-006 EPIC-037
 */
export interface BisociationEdge {
  id: string;
  edgeType: 'bisociation';
  source: string;
  target: string;
  rationale: string;
  confidence: number;
  status: BisociationStatus;
  bisociationId: string;
  category: 'note-note';
}

// ─── Response Types ──────────────────────────────────────────

/** Metadonnees de la reponse graphe */
export interface GraphResponseMeta {
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
  centerNodeId?: string;
  depth?: number;
}

/** Reponse complete de l'endpoint graphe */
export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphResponseMeta;
}

// ─── Argumentative Types (US-001 EPIC-026) ───────────────────

/** Les 4 rôles argumentatifs Toulmin */
export type ArgumentativeRole = 'supported_by' | 'warranted_by' | 'rebutted_by' | 'qualified_by';

/**
 * Libellés des rôles argumentatifs (verbes actifs) : CLÉS i18n traduites à l'affichage
 * (TS-006 EPIC-OBS-006, glossaire § 5 ; jamais de `t()` au niveau du module, OBJ-8).
 */
export const ARGUMENTATIVE_ROLE_LABEL_KEYS: Record<ArgumentativeRole, PlainKey> = {
  supported_by: 'graph.argument.role.supported_by',
  warranted_by: 'graph.argument.role.warranted_by',
  rebutted_by: 'graph.argument.role.rebutted_by',
  qualified_by: 'graph.argument.role.qualified_by',
};

/** Libellés nominaux pour les filtres/compteurs (clés i18n) */
export const ARGUMENTATIVE_ROLE_FILTER_LABEL_KEYS: Record<ArgumentativeRole, PlainKey> = {
  supported_by: 'graph.argument.filter.supported_by',
  warranted_by: 'graph.argument.filter.warranted_by',
  rebutted_by: 'graph.argument.filter.rebutted_by',
  qualified_by: 'graph.argument.filter.qualified_by',
};

/**
 * Labels Toulmin académiques des rôles — US-005 EPIC-026. Terminologie choisie par l'utilisateur
 * (réglage « Toulmin »), INVARIABLE quelle que soit la langue (glossaire § 5, colonne « mode
 * Toulmin (inchangé) ») : ce ne sont pas des libellés traduits (D3 de TS-006).
 */
export const ARGUMENTATIVE_ROLE_LABELS_TOULMIN: Record<ArgumentativeRole, string> = {
  supported_by: 'Support',
  warranted_by: 'Warrant',
  rebutted_by: 'Rebuttal',
  qualified_by: 'Qualifier',
};

/** Labels Toulmin nominaux pour les filtres — US-005 EPIC-026 (invariables, voir ci-dessus) */
export const ARGUMENTATIVE_ROLE_FILTER_LABELS_TOULMIN: Record<ArgumentativeRole, string> = {
  supported_by: 'Supports',
  warranted_by: 'Warrants',
  rebutted_by: 'Rebuttals',
  qualified_by: 'Qualifiers',
};

/** Traduit une clé de rôle ; un rôle inconnu de l'API s'affiche tel quel (donnée). */
function roleText(keys: Record<ArgumentativeRole, PlainKey>, role: ArgumentativeRole): string {
  const key = keys[role];
  return key ? t(key) : role;
}

/**
 * Retourne le label d'arête selon le mode terminologie.
 * @see US-005 EPIC-026
 */
export function getArgumentativeRoleLabel(role: ArgumentativeRole, useToulmin: boolean): string {
  return useToulmin
    ? (ARGUMENTATIVE_ROLE_LABELS_TOULMIN[role] ?? role)
    : roleText(ARGUMENTATIVE_ROLE_LABEL_KEYS, role);
}

/**
 * Retourne le label de filtre selon le mode terminologie.
 * @see US-005 EPIC-026
 */
export function getArgumentativeRoleFilterLabel(
  role: ArgumentativeRole,
  useToulmin: boolean
): string {
  return useToulmin
    ? (ARGUMENTATIVE_ROLE_FILTER_LABELS_TOULMIN[role] ?? role)
    : roleText(ARGUMENTATIVE_ROLE_FILTER_LABEL_KEYS, role);
}

/** Descriptions (info-bulle) en une phrase pour chaque rôle : clés i18n */
export const ARGUMENTATIVE_ROLE_DESCRIPTION_KEYS: Record<ArgumentativeRole, PlainKey> = {
  supported_by: 'graph.argument.description.supported_by',
  warranted_by: 'graph.argument.description.warranted_by',
  rebutted_by: 'graph.argument.description.rebutted_by',
  qualified_by: 'graph.argument.description.qualified_by',
};

/** Description traduite d'un rôle (chaîne vide pour un rôle inconnu). */
export function getArgumentativeRoleDescription(role: ArgumentativeRole): string {
  const key = ARGUMENTATIVE_ROLE_DESCRIPTION_KEYS[role];
  return key ? t(key) : '';
}

/** Arête argumentative (chunk-chunk via chunk_argument_relations) */
export interface ArgumentativeEdge {
  id: string;
  edgeType: 'argumentative';
  source: string; // noteId source
  target: string; // noteId cible
  argumentRole: ArgumentativeRole;
  confidence: number; // 0-1
  context?: string; // extrait justificatif max 200 chars
  createdBy: 'ai' | 'user';
  category: 'note-note';
}

/** Mode d'affichage du graphe (sémantique ou argumentatif) */
export type GraphDisplayMode = 'semantic' | 'argumentative';

// ─── Workbench Action Types (TS-005 EPIC-032) ────────────────

/**
 * Action graphe envoyée par le serveur via l'event SSE `graph_actions`.
 * Utilisée par le mode Workbench pour piloter GraphView depuis AIPanelView.
 *
 * @see TS-005 EPIC-032
 */
export interface GraphAction {
  /** Type d'action à appliquer sur le graphe */
  type: 'highlight' | 'dim' | 'focus' | 'filter_edges';
  /** IDs des nœuds concernés (highlight, dim) */
  nodeIds?: string[];
  /** ID du nœud à centrer (focus) */
  nodeId?: string;
  /** Types d'arêtes à filtrer (filter_edges) */
  edgeTypes?: string[];
}

// ─── Edge Filter Types (TS-004 EPIC-OBS-009) ─────────────────

/**
 * Types d'arêtes sémantiques filtrables dans le Workbench.
 * @see TS-004 EPIC-OBS-009
 */
export type SemanticEdgeType = 'tension' | 'elaboration' | 'source';

/**
 * Valeur du filtre d'arête : 'all' (tout afficher) ou un type sémantique spécifique.
 * @see TS-004 EPIC-OBS-009
 */
export type EdgeTypeFilter = 'all' | SemanticEdgeType;

// ─── View/Layout Modes ───────────────────────────────────────

/** Modes de vue du graphe */
export type GraphViewMode = 'local' | 'global';

/** Modes de layout du graphe */
export type GraphLayoutMode = 'network' | 'tree';

// ─── Theme Colors ────────────────────────────────────────────

/**
 * Couleurs du design system lues depuis les CSS variables du DOM.
 * Les valeurs sont des strings hex (#rrggbb) ou rgb() directement
 * utilisables par le Canvas 2D.
 */
export interface ThemeColors {
  // Backgrounds
  bgApp: string;
  bgSurface: string;
  bgCard: string;
  bgElevated: string;

  // Text
  textPrimary: string;
  textBody: string;
  textMuted: string;
  textSubtle: string;
  textFaint: string;

  // Accent
  accentPrimary: string;
  accentSecondary: string;
  accentLight: string;

  // Borders
  borderDefault: string;
  borderSubtle: string;
  /** Bordure forte pour aretes par defaut */
  borderStrong: string;

  /** Couleur des liens/URL */
  link: string;

  // Semantic
  conceptPrimary: string;
  info: string;
  warning: string;
  error: string;
  success: string;
}
