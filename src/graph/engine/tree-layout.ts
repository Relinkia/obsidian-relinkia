// Source: nouveau fichier — layout arbre pour taxonomie concepts (US-007)
// Date: 2026-03-08

import type { GraphNode, GraphEdge } from '../types/graph-types';

/** Espacement vertical entre niveaux (px en coordonnees graphe) */
export const TREE_LEVEL_SPACING = 80;

/** Espacement horizontal entre noeuds du meme niveau */
export const TREE_NODE_SPACING = 40;

export interface TreeLayoutResult {
  /** Positions calculees pour chaque concept (coordonnees graphe) */
  positions: Map<string, { x: number; y: number }>;
  /** IDs des concepts racines (niveau 0 — pas de parent broader) */
  roots: string[];
  /** IDs des concepts orphelins (aucune relation broader/narrower) */
  orphans: string[];
  /** Map parent → enfants pour l'expand/collapse */
  childrenMap: Map<string, string[]>;
}

export class TreeLayoutEngine {
  /**
   * Calcule le layout arbre top-down a partir des concepts et relations broader/narrower.
   *
   * Algorithme :
   * 1. Extraire les edges broader/narrower entre concepts
   * 2. Construire le DAG (parent → enfants)
   * 3. Detecter les cycles et les ignorer silencieusement
   * 4. Calculer les niveaux (BFS depuis les racines)
   * 5. Positionner les noeuds par niveau (x = index horizontal, y = level * spacing)
   */
  computeLayout(
    nodes: GraphNode[],
    edges: GraphEdge[],
    collapsedNodes?: Set<string>
  ): TreeLayoutResult {
    const conceptIds = new Set(nodes.filter((n) => n.type === 'concept').map((n) => n.id));

    // 1. Extraire les relations broader/narrower
    const childrenMap = new Map<string, string[]>();
    const parentMap = new Map<string, string>();
    const hasRelation = new Set<string>();

    for (const edge of edges) {
      if (edge.edgeType !== 'concept_relation') continue;
      const rel = edge;
      if (rel.relationType !== 'broader' && rel.relationType !== 'narrower') continue;
      if (!conceptIds.has(rel.source) || !conceptIds.has(rel.target)) continue;

      let parentId: string;
      let childId: string;

      if (rel.relationType === 'broader') {
        // broader: source has broader = target → target est parent de source
        parentId = rel.target;
        childId = rel.source;
      } else {
        // narrower: source has narrower = target → source est parent de target
        parentId = rel.source;
        childId = rel.target;
      }

      hasRelation.add(parentId);
      hasRelation.add(childId);

      // Ignorer les cycles : un noeud ne peut avoir qu'un seul parent
      if (parentMap.has(childId)) continue;
      parentMap.set(childId, parentId);

      if (!childrenMap.has(parentId)) childrenMap.set(parentId, []);
      childrenMap.get(parentId)?.push(childId);
    }

    // 2. Identifier racines (concepts avec relations mais sans parent)
    const roots: string[] = [];
    for (const id of hasRelation) {
      if (!parentMap.has(id)) roots.push(id);
    }

    // 3. Identifier orphelins (concepts sans aucune relation broader/narrower)
    const orphans: string[] = [];
    for (const id of conceptIds) {
      if (!hasRelation.has(id)) orphans.push(id);
    }

    // 4. Calculer les niveaux par BFS
    const levels = new Map<string, number>();
    const queue: string[] = [...roots];
    for (const r of roots) levels.set(r, 0);

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const currentLevel = levels.get(current) ?? 0;
      const children = childrenMap.get(current) ?? [];

      for (const child of children) {
        if (levels.has(child)) continue; // Cycle protection
        levels.set(child, currentLevel + 1);
        queue.push(child);
      }
    }

    // 5. Collecter les noeuds masques par collapse
    const hiddenNodes = new Set<string>();
    if (collapsedNodes) {
      const hideSubtree = (nodeId: string) => {
        const children = childrenMap.get(nodeId) ?? [];
        for (const child of children) {
          hiddenNodes.add(child);
          hideSubtree(child);
        }
      };
      for (const collapsed of collapsedNodes) {
        hideSubtree(collapsed);
      }
    }

    // 6. Grouper par niveau (en excluant les noeuds masques)
    const nodesByLevel = new Map<number, string[]>();
    for (const [id, level] of levels) {
      if (hiddenNodes.has(id)) continue;
      if (!nodesByLevel.has(level)) nodesByLevel.set(level, []);
      nodesByLevel.get(level)?.push(id);
    }

    // 7. Positionner
    const positions = new Map<string, { x: number; y: number }>();
    let maxLevel = 0;
    for (const level of nodesByLevel.keys()) {
      if (level > maxLevel) maxLevel = level;
    }

    for (const [level, ids] of nodesByLevel) {
      const count = ids.length;
      const totalWidth = (count - 1) * TREE_NODE_SPACING;
      const startX = -totalWidth / 2;

      for (let i = 0; i < ids.length; i++) {
        positions.set(ids[i], {
          x: startX + i * TREE_NODE_SPACING,
          y: level * TREE_LEVEL_SPACING,
        });
      }
    }

    // 8. Positionner les orphelins en bas
    const orphanLevel = maxLevel + 2;
    const visibleOrphans = orphans.filter((id) => !hiddenNodes.has(id));
    const orphanCount = visibleOrphans.length;
    const orphanTotalWidth = (orphanCount - 1) * TREE_NODE_SPACING;
    const orphanStartX = -orphanTotalWidth / 2;

    for (let i = 0; i < visibleOrphans.length; i++) {
      positions.set(visibleOrphans[i], {
        x: orphanStartX + i * TREE_NODE_SPACING,
        y: orphanLevel * TREE_LEVEL_SPACING,
      });
    }

    return { positions, roots, orphans, childrenMap };
  }

  /**
   * Filtre les noeuds et edges pour le mode arbre.
   * Ne garde que les concepts positionnes (+ notes si showNotes) et les edges broader/narrower.
   */
  filterForTree(
    nodes: GraphNode[],
    edges: GraphEdge[],
    showNotes: boolean,
    collapsedNodes?: Set<string>,
    positions?: Map<string, { x: number; y: number }>
  ): { nodes: GraphNode[]; edges: GraphEdge[] } {
    const visibleIds = new Set(positions?.keys() ?? []);

    const filteredNodes = nodes.filter((n) => {
      if (n.type === 'concept') return visibleIds.has(n.id);
      if (n.type === 'note') return showNotes;
      return false;
    });

    const filteredEdges = edges.filter((e) => {
      if (e.edgeType === 'concept_relation') {
        const rel = e;
        if (rel.relationType !== 'broader' && rel.relationType !== 'narrower') return false;
        return visibleIds.has(e.source) && visibleIds.has(e.target);
      }
      if (showNotes && e.edgeType === 'concept_mention') {
        return visibleIds.has(e.source) || visibleIds.has(e.target);
      }
      return false;
    });

    return { nodes: filteredNodes, edges: filteredEdges };
  }
}
