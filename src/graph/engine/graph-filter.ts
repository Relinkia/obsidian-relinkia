// Source: libs/graph/feature/src/stores/graphFilterStore.ts (web)
//         libs/graph/feature/src/components/KnowledgeGraph.tsx (web)
// Derniere synchronisation: 2026-03-07
// Adaptations: Zustand elimine, classe vanilla avec getter/setter et callback
// Note: minConfidence defaut 0.5 (plugin) vs 0 (web) — choix delibere PO

import type {
  GraphNode,
  GraphEdge,
  ArgumentativeRole,
  GraphDisplayMode,
  EdgeTypeFilter,
} from '../types/graph-types';
import type { ArgumentativeForceLink } from '../renderers/renderer-types';

// ─── Interface ──────────────────────────────────────────────

/** Etat des filtres du graphe */
export interface GraphFilters {
  /** Afficher les concepts */
  showConcepts: boolean;
  /** Afficher les notes */
  showNotes: boolean;
  /** Afficher les suggestions IA (concepts non valides, confiance < 1.0) */
  showAISuggestions: boolean;
  /** Seuil minimum de confiance IA (0.0–1.0) */
  minConfidence: number;
  /** Recherche textuelle (filtre sur label, case-insensitive) */
  searchQuery: string;
  /** Afficher les noeuds orphelins (connectionCount === 0) */
  showOrphans: boolean;
  /** Filtre par type d'arête sémantique ('all' = pas de filtre) — TS-004 EPIC-OBS-009 */
  edgeTypeFilter: EdgeTypeFilter;
  /** Année de composition minimum (null = pas de filtre) — EPIC-069 US-001 */
  dateFrom: number | null;
  /** Année de composition maximum (null = pas de filtre) — EPIC-069 US-001 */
  dateTo: number | null;
}

/** Valeurs par defaut des filtres */
export const DEFAULT_FILTERS: Readonly<GraphFilters> = {
  showConcepts: true,
  showNotes: true,
  showAISuggestions: true,
  minConfidence: 0.5,
  searchQuery: '',
  showOrphans: true,
  edgeTypeFilter: 'all',
  dateFrom: null,
  dateTo: null,
};

// ─── Classe ─────────────────────────────────────────────────

export class GraphFilterState {
  private _filters: GraphFilters;

  /** Callback appele a chaque changement de filtre */
  onChange: (() => void) | null = null;

  constructor(initial?: Partial<GraphFilters>) {
    this._filters = { ...DEFAULT_FILTERS, ...initial };
  }

  // ─── Getters / Setters ──────────────────────────────────

  get showConcepts(): boolean {
    return this._filters.showConcepts;
  }
  set showConcepts(v: boolean) {
    this._filters.showConcepts = v;
    this.notify();
  }

  get showNotes(): boolean {
    return this._filters.showNotes;
  }
  set showNotes(v: boolean) {
    this._filters.showNotes = v;
    this.notify();
  }

  get showAISuggestions(): boolean {
    return this._filters.showAISuggestions;
  }
  set showAISuggestions(v: boolean) {
    this._filters.showAISuggestions = v;
    this.notify();
  }

  get minConfidence(): number {
    return this._filters.minConfidence;
  }
  set minConfidence(v: number) {
    this._filters.minConfidence = v;
    this.notify();
  }

  get searchQuery(): string {
    return this._filters.searchQuery;
  }
  set searchQuery(v: string) {
    this._filters.searchQuery = v;
    this.notify();
  }

  get showOrphans(): boolean {
    return this._filters.showOrphans;
  }
  set showOrphans(v: boolean) {
    this._filters.showOrphans = v;
    this.notify();
  }

  /** Filtre par type d'arête sémantique — TS-004 EPIC-OBS-009 */
  get edgeTypeFilter(): EdgeTypeFilter {
    return this._filters.edgeTypeFilter;
  }
  set edgeTypeFilter(v: EdgeTypeFilter) {
    this._filters.edgeTypeFilter = v;
    this.notify();
  }

  /** Année de composition minimum — EPIC-069 US-001 */
  get dateFrom(): number | null {
    return this._filters.dateFrom;
  }
  set dateFrom(v: number | null) {
    this._filters.dateFrom = v;
    this.notify();
  }

  /** Année de composition maximum — EPIC-069 US-001 */
  get dateTo(): number | null {
    return this._filters.dateTo;
  }
  set dateTo(v: number | null) {
    this._filters.dateTo = v;
    this.notify();
  }

  /** Retourne une copie de l'etat actuel des filtres */
  getFilters(): GraphFilters {
    return { ...this._filters };
  }

  /** Reinitialise tous les filtres aux valeurs par defaut */
  reset(): void {
    this._filters = { ...DEFAULT_FILTERS };
    this.notify();
  }

  // ─── Filtrage des noeuds ──────────────────────────────────

  /**
   * Filtre les noeuds selon l'etat actuel des filtres.
   * Ordre des predicats : type → confiance → recherche → orphelins → exemption centre.
   * Miroir de KnowledgeGraph.tsx useMemo filteredNodes.
   */
  filterNodes(nodes: GraphNode[], centerNodeId?: string): GraphNode[] {
    let result = nodes;

    // 1. Filtrage par type — concepts
    if (!this._filters.showConcepts) {
      result = result.filter((n) => n.type !== 'concept');
    }

    // 2. Filtrage par type — notes
    if (!this._filters.showNotes) {
      result = result.filter((n) => n.type !== 'note');
    }

    // 3. Seuil de confiance IA (concepts uniquement)
    if (this._filters.minConfidence > 0) {
      result = result.filter((n) => {
        if (n.type !== 'concept') return true;
        return n.confidence >= this._filters.minConfidence;
      });
    }

    // 4. Recherche textuelle (substring, case-insensitive)
    const query = this._filters.searchQuery.trim().toLowerCase();
    if (query) {
      result = result.filter((n) => n.label.toLowerCase().includes(query));
    }

    // 5. Filtrage des orphelins
    if (!this._filters.showOrphans) {
      result = result.filter((n) => n.connectionCount > 0);
    }

    // 6. Exemption du noeud central (graphe local — toujours visible)
    if (centerNodeId && !result.some((n) => n.id === centerNodeId)) {
      const centerNode = nodes.find((n) => n.id === centerNodeId);
      if (centerNode) {
        result = [...result, centerNode];
      }
    }

    // 7. Filtrage temporel par année de composition — EPIC-069 US-001
    const hasDateFilter = this._filters.dateFrom != null || this._filters.dateTo != null;
    if (hasDateFilter) {
      result = result.filter((n) => {
        if (n.type !== 'note') return true;
        const noteNode = n;
        if (!noteNode.compositionDate) return false;
        const year = new Date(noteNode.compositionDate).getUTCFullYear();
        if (this._filters.dateFrom != null && year < this._filters.dateFrom) return false;
        if (this._filters.dateTo != null && year > this._filters.dateTo) return false;
        return true;
      });
    }

    return result;
  }

  // ─── Filtrage des aretes ──────────────────────────────────

  /**
   * Filtre les aretes selon les noeuds visibles et les filtres actifs.
   * Miroir de KnowledgeGraph.tsx useMemo filteredLinks.
   *
   * @param edges - Toutes les aretes du graphe
   * @param visibleNodeIds - Set des IDs de noeuds visibles (apres filterNodes)
   * @param nodeMap - Map id → GraphNode pour le filtre IA (requis si showAISuggestions=false)
   */
  filterEdges(
    edges: GraphEdge[],
    visibleNodeIds: Set<string>,
    nodeMap?: Map<string, GraphNode>
  ): GraphEdge[] {
    // 1. Retirer les aretes dont un endpoint est masque
    let result = edges.filter((e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target));

    // 2. Filtrer les aretes impliquant des concepts IA non valides
    if (!this._filters.showAISuggestions && nodeMap) {
      result = result.filter((e) => {
        const sourceNode = nodeMap.get(e.source);
        const targetNode = nodeMap.get(e.target);
        const sourceIsUnvalidated = sourceNode?.type === 'concept' && sourceNode.confidence < 1.0;
        const targetIsUnvalidated = targetNode?.type === 'concept' && targetNode.confidence < 1.0;
        return !sourceIsUnvalidated && !targetIsUnvalidated;
      });
    }

    // 3. Filtrage par type d'arête sémantique — TS-004 EPIC-OBS-009
    if (this._filters.edgeTypeFilter !== 'all') {
      const targetType = this._filters.edgeTypeFilter;
      result = result.filter((e) => {
        // Ne filtrer que les wikilinks (arêtes sémantiques note-note)
        // Les autres types d'arêtes (concept_mention, concept_relation, bisociation) sont conservés
        if (e.edgeType !== 'wikilink') return true;
        const wikilinkEdge = e;
        // Conserver l'arête si son relationType correspond au filtre
        return wikilinkEdge.relationType === targetType;
      });
    }

    return result;
  }

  // ─── Mode argumentatif (US-001 EPIC-026) ────────────────────

  /** Mode d'affichage actuel : 'semantic' (défaut) ou 'argumentative' */
  private _displayMode: GraphDisplayMode = 'semantic';

  /** Rôles argumentatifs visibles (tous actifs par défaut) */
  private _visibleArgumentativeRoles: Set<ArgumentativeRole> = new Set([
    'supported_by',
    'warranted_by',
    'rebutted_by',
    'qualified_by',
  ]);

  get displayMode(): GraphDisplayMode {
    return this._displayMode;
  }

  setDisplayMode(mode: GraphDisplayMode): void {
    this._displayMode = mode;
    this.notify();
  }

  get visibleArgumentativeRoles(): ReadonlySet<ArgumentativeRole> {
    return this._visibleArgumentativeRoles;
  }

  setArgumentativeRoleVisible(role: ArgumentativeRole, visible: boolean): void {
    if (visible) {
      this._visibleArgumentativeRoles.add(role);
    } else {
      this._visibleArgumentativeRoles.delete(role);
    }
    this.notify();
  }

  resetArgumentativeRoles(): void {
    this._visibleArgumentativeRoles = new Set([
      'supported_by',
      'warranted_by',
      'rebutted_by',
      'qualified_by',
    ]);
    this.notify();
  }

  /**
   * Filtre les arêtes argumentatives selon les rôles visibles et les nœuds visibles.
   * @see US-001 EPIC-026
   */
  filterArgumentativeEdges(
    edges: ArgumentativeForceLink[],
    visibleNodeIds: Set<string>
  ): ArgumentativeForceLink[] {
    return edges.filter(
      (e) =>
        visibleNodeIds.has(e.source) &&
        visibleNodeIds.has(e.target) &&
        this._visibleArgumentativeRoles.has(e.argumentRole)
    );
  }

  // ─── Interne ──────────────────────────────────────────────

  private notify(): void {
    this.onChange?.();
  }
}
