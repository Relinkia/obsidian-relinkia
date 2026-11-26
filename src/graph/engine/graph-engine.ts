// Source: nouveau fichier — inspire de KnowledgeGraph.tsx (web)
// Derniere synchronisation: 2026-03-07
// Adaptations: vanilla TypeScript, classe autonome sans React

import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
  type Simulation,
  type ForceLink,
} from 'd3-force';
import { quadtree, type Quadtree } from 'd3-quadtree';
import type {
  ThemeColors,
  GraphNode,
  GraphEdge,
  BisociationEdge,
  DuplicateEdge,
} from '../types/graph-types';
import type {
  ForceGraphNode,
  ForceGraphLink,
  NodeRenderOptions,
  LinkRenderOptions,
} from '../renderers/renderer-types';
import { renderNode, getNodeRadius } from '../renderers/node-renderers';
import {
  getLinkColor,
  getLinkWidth,
  getLinkDash,
  getArrowLength,
  getLinkCurvature,
} from '../renderers/link-renderers';
import { BASE_NODE_SIZE } from '../renderers/renderer-constants';
import {
  BisociationValidationPopover,
  type BisociationSuccessCallback,
} from '../popover/bisociation-validation-popover'; // TS-006 EPIC-037
import type { BisociationForceLink } from '../renderers/renderer-types'; // TS-006 EPIC-037
import type { RelinkiaApiClient } from '../../services/api-client'; // TS-006 EPIC-037
import type { InferredRelationForceLink } from '../renderers/renderer-types'; // TS-003 EPIC-OBS-009
import type { GraphForceParams } from '../config-panel/graph-force-types'; // IMP-012
import type { ConceptLensData } from './graph-concept-lens-types'; // TS-007 EPIC-OBS-009

// ─── Constantes de physique ─────────────────────────────────

/** Force de repulsion entre noeuds */
export const CHARGE_STRENGTH = -120;

/** Distance preferee des aretes */
export const LINK_DISTANCE = 80;

/** Rayon de collision (evite le chevauchement) */
export const COLLIDE_RADIUS = BASE_NODE_SIZE + 2;

/** Ticks de warmup (stabilisation initiale) */
export const WARMUP_TICKS = 50;

/** Padding par defaut pour zoomToFit */
export const ZOOM_TO_FIT_PADDING = 40;

/** Zoom minimum */
export const MIN_ZOOM = 0.1;

/** Zoom maximum */
export const MAX_ZOOM = 4;

// ─── Transform ──────────────────────────────────────────────

/** Transform du viewport (translation + scale) */
export interface ViewTransform {
  x: number;
  y: number;
  k: number;
}

// ─── Framework M3 ───────────────────────────────────────────

/**
 * Position normalisée d'un nœud dans le cadre analytique M3.
 * xNorm et yNorm sont dans l'intervalle [-1, 1].
 * @see TS-005 EPIC-OBS-009
 */
export interface FrameworkPosition {
  nodeId: string;
  /** Position normalisée [-1, 1] sur l'axe horizontal */
  xNorm: number;
  /** Position normalisée [-1, 1] sur l'axe vertical */
  yNorm: number;
}

// ─── Classe GraphEngine ─────────────────────────────────────

export class GraphEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private container: HTMLElement;
  private resizeObserver: ResizeObserver;

  private simulation: Simulation<ForceGraphNode, ForceGraphLink> | null = null;
  private nodes: ForceGraphNode[] = [];
  private links: ForceGraphLink[] = [];
  private nodeMap: Map<string, ForceGraphNode> = new Map();
  private qt: Quadtree<ForceGraphNode> | null = null;

  private transform: ViewTransform = { x: 0, y: 0, k: 1 };
  private colors: ThemeColors | null = null;
  private rafId: number | null = null;
  private isSimulationRunning = false;
  private needsRedraw = false;

  // Options de rendu (mises a jour par les US)
  private _selectedNodeId: string | null = null;
  private _centerNodeId: string | null = null;
  private _highlightNodes: Set<string> = new Set();
  private _highlightLinks: Set<ForceGraphLink> = new Set();
  private _isHoverActive = false;
  private _nodeSizeMultiplier = 1.0;
  private _nodeGroupColors: Map<string, string> = new Map();
  private _pulsingLinks: Set<string> | undefined = undefined;
  private _expandableNodes: Set<string> = new Set();
  private _collapsedNodes: Set<string> = new Set();
  /** Nœuds sélectionnés en mode M3 (US-012 EPIC-OBS-009) */
  private _m3SelectedNodeIds: Set<string> = new Set();

  // TS-006 EPIC-037 — Popover de validation bisociation
  private bisociationPopover: BisociationValidationPopover | null = null;
  private apiClient: RelinkiaApiClient | null = null;

  // TS-007 EPIC-037 — Badges de maturité des clusters
  private clusterBadges: Map<string, 'mature' | 'in_progress' | 'immature'> = new Map();

  // TS-001 EPIC-OBS-009 — Arêtes bisociation overlay
  private bisociationLinks: ForceGraphLink[] = [];

  // US-002 EPIC-OBS-009 — Arêtes duplicate overlay (orange)
  private duplicateLinks: ForceGraphLink[] = [];
  private rawDuplicateEdges: DuplicateEdge[] = [];

  // TS-003 EPIC-OBS-009 — Arêtes inférées entre concepts (lentille Concepts)
  private inferredLinks: ForceGraphLink[] = [];

  // TS-007 EPIC-OBS-009 — Données lentille Concepts (stockage sans rendu immédiat)
  private conceptLensData: ConceptLensData | null = null;

  // US-014 EPIC-OBS-009 — Pool de nœuds notes sauvegardé pendant la lentille Concepts
  /** Pool de nœuds notes sauvegardé pendant la lentille Concepts. null si lentille Notes active. */
  private _notesPoolNodes: ForceGraphNode[] | null = null;
  /** Pool de liens sauvegardé pendant la lentille Concepts (notes + overlays). */
  private _notesPoolLinks: ForceGraphLink[] | null = null;
  /** true si la lentille Concepts est actuellement rendue */
  private _isConceptLensActive = false;

  constructor(container: HTMLElement) {
    this.container = container;

    // Creer le Canvas
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'relinkia-graph-canvas';
    container.appendChild(this.canvas);

    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context not available');
    this.ctx = ctx;

    // ResizeObserver
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.handleResize();
  }

  // ─── API publique : donnees ───────────────────────────────

  /** Alimente le moteur avec les noeuds et aretes du graphe. */
  setData(graphNodes: GraphNode[], graphEdges: GraphEdge[], colors: ThemeColors): void {
    this.colors = colors;

    // Convertir GraphNode[] -> ForceGraphNode[]
    this.nodes = graphNodes.map((n) => this.toForceNode(n));
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));

    // Convertir GraphEdge[] -> ForceGraphLink[]
    this.links = graphEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    // Réinitialiser le overlay bisociation — TS-001 EPIC-OBS-009
    this.bisociationLinks = [];

    // Réinitialiser le overlay duplicate — US-002 EPIC-OBS-009
    this.duplicateLinks = [];
    this.rawDuplicateEdges = [];

    // Réinitialiser le overlay inferred — TS-003 EPIC-OBS-009
    this.inferredLinks = [];

    // Lancer la simulation
    this.initSimulation();
    this.rebuildQuadtree();
    this.zoomToFit();
    this.startRenderLoop();
  }

  /**
   * Ajoute des noeuds et aretes a la simulation existante sans la reinitialiser.
   * Preserve les positions des noeuds existants.
   * Si aucune simulation active, appelle setData().
   */
  mergeData(graphNodes: GraphNode[], graphEdges: GraphEdge[], colors: ThemeColors): void {
    if (!this.simulation) {
      this.setData(graphNodes, graphEdges, colors);
      return;
    }

    this.colors = colors;

    // Convertir les nouveaux noeuds en preservant les positions des existants
    const newNodes: ForceGraphNode[] = [];
    const existingPositions = new Map(
      this.nodes.map((n) => [n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy }])
    );

    for (const gn of graphNodes) {
      const fn = this.toForceNode(gn);
      const pos = existingPositions.get(fn.id);
      if (pos) {
        fn.x = pos.x;
        fn.y = pos.y;
        fn.vx = pos.vx;
        fn.vy = pos.vy;
      }
      newNodes.push(fn);
    }

    this.nodes = newNodes;
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));

    this.links = graphEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    // Réinitialiser le overlay bisociation — TS-001 EPIC-OBS-009
    this.bisociationLinks = [];

    // Réinitialiser le overlay duplicate — US-002 EPIC-OBS-009
    this.duplicateLinks = [];
    this.rawDuplicateEdges = [];

    // Réinitialiser le overlay inferred — TS-003 EPIC-OBS-009
    this.inferredLinks = [];

    // Mettre a jour la simulation sans la reinitialiser
    this.simulation.nodes(this.nodes);
    const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }

    this.rebuildQuadtree();
    // Pas de zoomToFit — on garde le viewport actuel
  }

  /** Met a jour les couleurs du theme et redessine. */
  setColors(colors: ThemeColors): void {
    this.colors = colors;
    this.requestRedraw();
  }

  /**
   * Met à jour les paramètres de force de la simulation sans la réinitialiser.
   * @see IMP-012
   */
  updateForceParams(params: GraphForceParams): void {
    if (!this.simulation) return;
    const chargeForce = this.simulation.force<ReturnType<typeof forceManyBody>>('charge');
    chargeForce?.strength(params.chargeStrength);
    const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    linkForce?.distance(params.linkDistance);
    this.simulation.alphaDecay(params.alphaDecay);
    this.simulation.alpha(0.3).restart();
  }

  // ─── API publique : transform ─────────────────────────────

  /** Definit le transform du viewport. */
  setTransform(x: number, y: number, k: number): void {
    this.transform = { x, y, k: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k)) };
    this.requestRedraw();
  }

  /** Retourne le transform actuel. */
  getTransform(): ViewTransform {
    return { ...this.transform };
  }

  /** Convertit des coordonnees ecran en coordonnees graphe. */
  screenToGraph(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.transform.x) / this.transform.k,
      y: (sy - this.transform.y) / this.transform.k,
    };
  }

  /** Convertit des coordonnees graphe en coordonnees ecran. */
  graphToScreen(gx: number, gy: number): { x: number; y: number } {
    return {
      x: gx * this.transform.k + this.transform.x,
      y: gy * this.transform.k + this.transform.y,
    };
  }

  /** Calcule et applique le transform pour voir tout le graphe. */
  zoomToFit(padding: number = ZOOM_TO_FIT_PADDING, maxZoom: number = MAX_ZOOM): void {
    if (this.nodes.length === 0) return;

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const n of this.nodes) {
      const nx = n.x ?? 0;
      const ny = n.y ?? 0;
      if (nx < minX) minX = nx;
      if (ny < minY) minY = ny;
      if (nx > maxX) maxX = nx;
      if (ny > maxY) maxY = ny;
    }

    const graphWidth = maxX - minX || 1;
    const graphHeight = maxY - minY || 1;
    const dpr = window.devicePixelRatio || 1;
    const canvasWidth = this.canvas.width / dpr;
    const canvasHeight = this.canvas.height / dpr;

    const k = Math.min(
      (canvasWidth - 2 * padding) / graphWidth,
      (canvasHeight - 2 * padding) / graphHeight,
      maxZoom
    );
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    this.transform = {
      x: canvasWidth / 2 - cx * k,
      y: canvasHeight / 2 - cy * k,
      k: Math.max(MIN_ZOOM, k),
    };
    this.requestRedraw();
  }

  // ─── API publique : hit detection ─────────────────────────

  /** Trouve le noeud le plus proche des coordonnees ecran. */
  findNodeAt(screenX: number, screenY: number): ForceGraphNode | null {
    if (!this.qt) return null;
    const { x, y } = this.screenToGraph(screenX, screenY);
    const searchRadius = getNodeRadius(this._nodeSizeMultiplier) + 4;
    const node = this.qt.find(x, y, searchRadius);
    if (!node) return null;
    const dx = (node.x ?? 0) - x;
    const dy = (node.y ?? 0) - y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    return dist <= searchRadius ? node : null;
  }

  // ─── API publique : options de rendu ──────────────────────

  set selectedNodeId(id: string | null) {
    this._selectedNodeId = id;
    this.requestRedraw();
  }
  get selectedNodeId(): string | null {
    return this._selectedNodeId;
  }

  set centerNodeId(id: string | null) {
    this._centerNodeId = id;
    this.requestRedraw();
  }
  get centerNodeId(): string | null {
    return this._centerNodeId;
  }

  set highlightNodes(nodes: Set<string>) {
    this._highlightNodes = nodes;
    this.requestRedraw();
  }
  get highlightNodes(): Set<string> {
    return this._highlightNodes;
  }

  set highlightLinks(links: Set<ForceGraphLink>) {
    this._highlightLinks = links;
    this.requestRedraw();
  }
  get highlightLinks(): Set<ForceGraphLink> {
    return this._highlightLinks;
  }

  set isHoverActive(active: boolean) {
    this._isHoverActive = active;
    this.requestRedraw();
  }
  get isHoverActive(): boolean {
    return this._isHoverActive;
  }

  set nodeSizeMultiplier(m: number) {
    this._nodeSizeMultiplier = m;
    this.requestRedraw();
  }
  get nodeSizeMultiplier(): number {
    return this._nodeSizeMultiplier;
  }

  set nodeGroupColors(colors: Map<string, string>) {
    this._nodeGroupColors = colors;
    this.requestRedraw();
  }
  get nodeGroupColors(): Map<string, string> {
    return this._nodeGroupColors;
  }

  set pulsingLinks(links: Set<string> | undefined) {
    this._pulsingLinks = links;
    this.requestRedraw();
  }
  get pulsingLinks(): Set<string> | undefined {
    return this._pulsingLinks;
  }

  set expandableNodes(nodes: Set<string>) {
    this._expandableNodes = nodes;
    this.requestRedraw();
  }
  get expandableNodes(): Set<string> {
    return this._expandableNodes;
  }

  set collapsedNodes(nodes: Set<string>) {
    this._collapsedNodes = nodes;
    this.requestRedraw();
  }
  get collapsedNodes(): Set<string> {
    return this._collapsedNodes;
  }

  // ─── API publique : accesseurs donnees ────────────────────

  getNodes(): ForceGraphNode[] {
    return this.nodes;
  }
  getLinks(): ForceGraphLink[] {
    return this.links;
  }
  getNodeMap(): Map<string, ForceGraphNode> {
    return this.nodeMap;
  }
  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  // ─── API publique : controle ──────────────────────────────

  /** Rechauffe la simulation (pour le drag de noeuds). */
  reheatSimulation(): void {
    if (!this.simulation) return;
    this.simulation.alphaTarget(0.3).restart();
    this.isSimulationRunning = true;
    this.startRenderLoop();
  }

  /** Refroidit la simulation (fin du drag). */
  coolSimulation(): void {
    if (!this.simulation) return;
    this.simulation.alphaTarget(0);
  }

  /** Reconstruit le quadtree (apres deplacement d'un noeud). */
  updateQuadtree(): void {
    this.rebuildQuadtree();
    this.needsRedraw = true;
  }

  /** Force un redessin au prochain frame. */
  requestRedraw(): void {
    this.needsRedraw = true;
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        this.render();
        this.needsRedraw = false;
      });
    }
  }

  /**
   * Applique un cadre analytique M3 en fixant les positions fx/fy des nœuds.
   *
   * Les positions normalisées [-1, 1] sont converties en coordonnées graphe
   * en utilisant 80% du demi-canvas comme référence.
   * Réchauffe la simulation pour que les positions soient appliquées visuellement.
   *
   * @param positions - Liste des positions normalisées par nœud
   * @see TS-005 EPIC-OBS-009
   */
  applyFramework(positions: FrameworkPosition[]): void {
    const w = this.canvas.width / 2;
    const h = this.canvas.height / 2;

    for (const pos of positions) {
      const node = this.nodeMap.get(pos.nodeId);
      if (!node) continue;
      node.fx = pos.xNorm * w * 0.8;
      node.fy = pos.yNorm * h * 0.8;
    }

    this.reheatSimulation();
  }

  /**
   * Réinitialise le cadre analytique M3 en libérant toutes les positions forcées.
   * Les nœuds reprennent leur comportement force-directed normal.
   *
   * @see TS-005 EPIC-OBS-009
   */
  clearFramework(): void {
    for (const node of this.nodes) {
      node.fx = undefined;
      node.fy = undefined;
    }
    this.reheatSimulation();
  }

  // ─── M3 multi-sélection (US-012 EPIC-OBS-009) ─────────────────

  /**
   * Remplace le Set des nœuds sélectionnés en mode M3.
   * Déclenche un redraw pour afficher les anneaux amber.
   */
  setM3SelectedNodeIds(ids: Set<string>): void {
    this._m3SelectedNodeIds = ids;
    this.requestRedraw();
  }

  getM3SelectedNodeIds(): Set<string> {
    return this._m3SelectedNodeIds;
  }

  /**
   * Réinitialise la sélection M3 (changement de mode).
   */
  clearM3Selection(): void {
    this._m3SelectedNodeIds = new Set();
    this.requestRedraw();
  }

  /**
   * Injecte le client API pour les appels PATCH bisociation.
   * Appelé par GraphView après initialisation.
   * @see TS-006 EPIC-037
   */
  setApiClient(apiClient: RelinkiaApiClient): void {
    this.apiClient = apiClient;
  }

  /**
   * Définit les badges de maturité des clusters à afficher sur le graphe.
   * Construit une Map nodeId → badge pour un rendu efficace.
   * Déclenche un redessin immédiat.
   *
   * @param badges - Tableau de clusters avec leurs badges et IDs de nœuds
   * @see TS-007 EPIC-037
   */
  setClusterBadges(
    badges: Array<{ nodeIds: string[]; badge: 'mature' | 'in_progress' | 'immature' }>
  ): void {
    this.clusterBadges.clear();
    for (const cluster of badges) {
      for (const nodeId of cluster.nodeIds) {
        this.clusterBadges.set(nodeId, cluster.badge);
      }
    }
    this.requestRedraw();
  }

  /**
   * Efface tous les badges de maturité et redessine le graphe.
   *
   * @see TS-007 EPIC-037
   */
  clearClusterBadges(): void {
    this.clusterBadges.clear();
    this.requestRedraw();
  }

  /**
   * Stocke les données lentille Concepts (nœuds + relations inférées).
   * RC-2 : si la lentille Concepts est active, re-rend immédiatement avec les nouvelles données.
   * Si la lentille Notes est active, stocke sans rendu.
   * Appelé par graph-view lors de la réception du WS `concept_lens:updated` ou du reset.
   *
   * @param data - Données structurées de la lentille Concepts
   * @see TS-007 EPIC-OBS-009
   * @see US-014 T5 RC-2
   */
  updateConceptLensData(data: ConceptLensData): void {
    this.conceptLensData = data;
    // RC-2 : si la lentille Concepts est active, re-rendre immédiatement avec les nouvelles données
    if (this._isConceptLensActive) {
      // Forcer le re-swap : _notesPoolNodes est déjà sauvegardé, le guard dans renderConceptLens
      // empêche l'écrasement du pool notes lors du re-swap
      this._isConceptLensActive = false;
      this.renderConceptLens();
    }
  }

  /**
   * Active la lentille Concepts dans le moteur :
   * - Sauvegarde le pool notes actuel (sauf si déjà sauvegardé — re-swap RC-2)
   * - Construit les nœuds concepts depuis conceptLensData
   * - Swap dans la simulation
   * - Injecte les arêtes inférées
   *
   * Idempotent : si la lentille Concepts est déjà active, ne fait rien.
   * @see US-014 T2
   */
  renderConceptLens(): void {
    if (this._isConceptLensActive) {
      return;
    } // Idempotent
    if (!this.conceptLensData || !this.simulation) {
      return;
    }

    try {
      // Sauvegarder le pool notes SEULEMENT si pas déjà sauvegardé (re-swap RC-2)
      if (this._notesPoolNodes === null) {
        this._notesPoolNodes = [...this.nodes];
        this._notesPoolLinks = [...this.links];
      }

      // Construire les nœuds concepts depuis le store TS-007
      const conceptForceNodes: ForceGraphNode[] = this.conceptLensData.conceptNodes.map((cn) => {
        const node: ForceGraphNode = {
          id: cn.id,
          type: 'concept' as const,
          label: cn.label,
          connectionCount: cn.sourceNoteIds.length,
        };
        // RÉSERVE-1 : utiliser _isNew (avec underscore) — convention du renderer existant
        // Le renderer lit node['_isNew'] via renderer-constants.ts getAnimationProps()
        node['_isNew'] = cn.isNew;
        return node;
      });

      // Construire les arêtes inférées depuis le store TS-007
      const conceptNodeIds = new Set(conceptForceNodes.map((n) => n.id));
      const inferredForceLinks: ForceGraphLink[] = this.conceptLensData.inferredEdges
        .filter((e) => conceptNodeIds.has(e.source) && conceptNodeIds.has(e.target))
        .map((e) => ({
          source: e.source,
          target: e.target,
          edgeType: 'inferred_relation' as const,
          sourceConceptId: e.source,
          targetConceptId: e.target,
          strength: 1,
          category: 'concept-concept' as const,
        }));

      // Swap dans la simulation
      this.nodes = conceptForceNodes;
      this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
      this.links = inferredForceLinks;
      this.inferredLinks = inferredForceLinks;
      this.bisociationLinks = [];
      this.duplicateLinks = [];

      this.simulation.nodes(this.nodes);
      const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
      if (linkForce) {
        linkForce.links(this.links).id((d) => d.id);
      }

      this._isConceptLensActive = true;

      // Warmup synchrone — même approche que initSimulation() (M2).
      // Sans warmup, d3-force place les nœuds en anneau compact (~50px rayon),
      // zoomToFit voit un bounding box minuscule → zoom trop fort, puis la simulation
      // écarte les nœuds et ils "explosent" visuellement. Avec WARMUP_TICKS ticks,
      // les nœuds atteignent un layout stable avant le premier rendu.
      this.simulation.alpha(1).restart();
      for (let i = 0; i < WARMUP_TICKS; i++) {
        this.simulation.tick();
      }
      this.rebuildQuadtree();

      // Redémarrer le render loop AVANT zoomToFit —
      // zoomToFit appelle requestRedraw() qui schedule un one-shot RAF si rafId===null.
      // En appelant startRenderLoop() en premier, le loop est déjà actif quand requestRedraw()
      // est appelé : il pose juste needsRedraw=true sans créer un second RAF concurrent.
      this.isSimulationRunning = true;
      this.startRenderLoop();
      // Recentrer la caméra sur le layout stable.
      // maxZoom=1.0 : cohérence visuelle avec M2 (nœuds apparaissent à une taille
      // comparable aux nœuds-notes, pas 3× plus grands comme avec maxZoom=1.5).
      this.zoomToFit(ZOOM_TO_FIT_PADDING, 1.0);
    } catch (err) {
      console.error('[Relinkia:DBG-6] ❌ ERREUR dans renderConceptLens:', err);
    }
  }

  /**
   * Désactive la lentille Concepts et restaure le pool notes sauvegardé.
   * Idempotent : si la lentille Notes est déjà active, ne fait rien.
   * @see US-014 T3
   */
  renderNotesLens(): void {
    if (!this._isConceptLensActive) return; // Idempotent
    if (!this._notesPoolNodes || !this._notesPoolLinks || !this.simulation) {
      // Cas dégénéré : pool absent — reset propre
      this._isConceptLensActive = false;
      this._notesPoolNodes = null;
      this._notesPoolLinks = null;
      return;
    }

    // Restaurer le pool notes
    this.nodes = this._notesPoolNodes;
    this.links = this._notesPoolLinks;
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));

    // Restaurer les overlays depuis les liens (bisociation, duplicate)
    this.bisociationLinks = this.links.filter((l) => l.edgeType === 'bisociation');
    this.duplicateLinks = this.links.filter((l) => l.edgeType === 'duplicate');
    this.inferredLinks = []; // Pas d'inferred en lentille Notes

    // Nettoyer le pool sauvegardé
    this._notesPoolNodes = null;
    this._notesPoolLinks = null;
    this._isConceptLensActive = false;

    this.simulation.nodes(this.nodes);
    const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }

    this.rebuildQuadtree();
    this.requestRedraw();
  }

  /**
   * Retourne les données lentille Concepts actuellement stockées.
   *
   * @see TS-007 EPIC-OBS-009
   */
  getConceptLensData(): ConceptLensData | null {
    return this.conceptLensData;
  }

  /**
   * Injecte les arêtes bisociation overlay dans la simulation en cours.
   * Remplace les précédentes arêtes bisociation sans relancer setData().
   * Les arêtes bisociation sont ajoutées à this.links (render loop) et au linkForce.
   *
   * @param edges - Tableau d'arêtes BisociationEdge à afficher
   * @see TS-001 EPIC-OBS-009
   */
  setBisociationLinks(edges: BisociationEdge[]): void {
    // Retirer les anciennes arêtes bisociation de this.links
    this.links = this.links.filter((l) => l.edgeType !== 'bisociation');

    // Convertir et filtrer (les deux nœuds doivent exister)
    this.bisociationLinks = edges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    // Fusionner dans this.links pour le render loop et le linkForce
    this.links = [...this.links, ...this.bisociationLinks];

    const linkForce = this.simulation?.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }
    this.requestRedraw();
  }

  /**
   * Injecte les arêtes duplicate overlay dans la simulation en cours.
   * Remplace les précédentes arêtes duplicate sans relancer setData().
   * Les arêtes duplicate sont ajoutées à this.links (render loop) et au linkForce.
   *
   * @param edges - Tableau d'arêtes DuplicateEdge à afficher
   * @see US-002 EPIC-OBS-009
   */
  setDuplicateLinks(edges: DuplicateEdge[]): void {
    // Retirer les anciennes arêtes duplicate de this.links
    this.links = this.links.filter((l) => l.edgeType !== 'duplicate');
    this.rawDuplicateEdges = edges;

    // Convertir et filtrer (les deux nœuds doivent exister)
    this.duplicateLinks = edges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    // Fusionner dans this.links pour le render loop et le linkForce
    this.links = [...this.links, ...this.duplicateLinks];

    const linkForce = this.simulation?.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }
    this.requestRedraw();
  }

  /**
   * Retourne les arêtes duplicate brutes actuellement affichées.
   * @see US-002 EPIC-OBS-009
   */
  getDuplicateLinks(): DuplicateEdge[] {
    return this.rawDuplicateEdges;
  }

  /**
   * Injecte les arêtes de relations inférées entre concepts dans la simulation en cours.
   * Remplace les précédentes arêtes inférées sans relancer setData().
   * Les arêtes inférées sont ajoutées à this.links (render loop) et au linkForce.
   *
   * @param edges - Tableau d'arêtes InferredRelationForceLink à afficher
   * @see TS-003 EPIC-OBS-009
   */
  setInferredLinks(edges: InferredRelationForceLink[]): void {
    // Retirer les anciennes arêtes inférées de this.links
    this.links = this.links.filter((l) => l.edgeType !== 'inferred_relation');

    // Filtrer (les deux nœuds doivent exister)
    this.inferredLinks = edges.filter(
      (e) => this.nodeMap.has(e.sourceConceptId) && this.nodeMap.has(e.targetConceptId)
    );

    // Fusionner dans this.links pour le render loop et le linkForce
    this.links = [...this.links, ...this.inferredLinks];

    const linkForce = this.simulation?.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }
    this.requestRedraw();
  }

  /**
   * Retire une arête de relation inférée du graphe par ses IDs de concepts.
   * Appelé après l'action "Ignorer" sur le popover.
   *
   * @param sourceConceptId - ID du concept source
   * @param targetConceptId - ID du concept cible
   * @see TS-003 EPIC-OBS-009
   */
  removeInferredLink(sourceConceptId: string, targetConceptId: string): void {
    this.links = this.links.filter(
      (l) =>
        !(
          l.edgeType === 'inferred_relation' &&
          (l as InferredRelationForceLink).sourceConceptId === sourceConceptId &&
          (l as InferredRelationForceLink).targetConceptId === targetConceptId
        )
    );
    this.inferredLinks = this.inferredLinks.filter(
      (l) =>
        !(
          (l as InferredRelationForceLink).sourceConceptId === sourceConceptId &&
          (l as InferredRelationForceLink).targetConceptId === targetConceptId
        )
    );

    const linkForce = this.simulation?.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }
    this.requestRedraw();
  }

  /**
   * Gère le clic sur un lien du graphe.
   * Si l'arête est une bisociation → ouvre BisociationValidationPopover.
   *
   * @param link - Lien cliqué
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param onBisociationSuccess - Callback optionnel après action sur bisociation
   * @see TS-006 EPIC-037
   */
  handleLinkClick(
    link: ForceGraphLink,
    canvasX: number,
    canvasY: number,
    onBisociationSuccess?: BisociationSuccessCallback
  ): void {
    if (link.edgeType === 'bisociation') {
      if (!this.apiClient) {
        console.warn(
          'Relinkia: apiClient not set on GraphEngine — cannot open bisociation popover'
        );
        return;
      }

      // Lazy-init du popover
      if (!this.bisociationPopover) {
        this.bisociationPopover = new BisociationValidationPopover(this.container);
      }

      const bisociationLink = link as BisociationForceLink;
      this.bisociationPopover.open(
        bisociationLink,
        canvasX,
        canvasY,
        this.apiClient,
        (action, updatedLink) => {
          // Callback par défaut : retirer l'arête si rejected
          if (action === 'rejected') {
            this.links = this.links.filter((l) => l !== link);
            // Re-init simulation avec les nouveaux liens
            if (this.simulation) {
              const linkForce =
                this.simulation.force<import('d3-force').ForceLink<ForceGraphNode, ForceGraphLink>>(
                  'link'
                );
              if (linkForce) {
                linkForce.links(this.links).id((d) => d.id);
              }
            }
            this.requestRedraw();
          }
          // Appeler le callback externe si fourni
          onBisociationSuccess?.(action, updatedLink);
        }
      );
    }
  }

  /** Arrete le moteur et libere les ressources. */
  destroy(): void {
    if (this.simulation) {
      this.simulation.stop();
      this.simulation = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    // TS-006 EPIC-037 — Détruire le popover bisociation
    this.bisociationPopover?.destroy();
    this.bisociationPopover = null;
    // TS-007 EPIC-037 — Nettoyer les badges de maturité
    this.clusterBadges.clear();
    // TS-003 EPIC-OBS-009 — Nettoyer les arêtes inférées
    this.inferredLinks = [];
    // TS-007 EPIC-OBS-009 — Nettoyer les données lentille Concepts
    this.conceptLensData = null;
    // US-014 EPIC-OBS-009 — Nettoyer le pool notes sauvegardé
    this._notesPoolNodes = null;
    this._notesPoolLinks = null;
    this._isConceptLensActive = false;
    this.resizeObserver.disconnect();
    this.canvas.remove();
    this.nodes = [];
    this.links = [];
    this.nodeMap.clear();
    this.qt = null;
  }

  // ─── Interne : simulation ─────────────────────────────────

  private initSimulation(): void {
    if (this.simulation) {
      this.simulation.stop();
    }

    this.simulation = forceSimulation<ForceGraphNode>(this.nodes)
      .force('charge', forceManyBody().strength(CHARGE_STRENGTH))
      .force(
        'link',
        forceLink<ForceGraphNode, ForceGraphLink>(this.links)
          .id((d) => d.id)
          .distance(LINK_DISTANCE)
      )
      .force('center', forceCenter(0, 0))
      .force('collide', forceCollide<ForceGraphNode>(COLLIDE_RADIUS))
      .on('tick', () => {
        this.rebuildQuadtree();
        this.needsRedraw = true;
      })
      .on('end', () => {
        this.isSimulationRunning = false;
      });

    // Warmup : executer les N premiers ticks immediatement
    for (let i = 0; i < WARMUP_TICKS; i++) {
      this.simulation.tick();
    }
    this.rebuildQuadtree();
    this.isSimulationRunning = true;
  }

  // ─── Interne : quadtree ───────────────────────────────────

  private rebuildQuadtree(): void {
    this.qt = quadtree<ForceGraphNode>()
      .x((d) => d.x ?? 0)
      .y((d) => d.y ?? 0)
      .addAll(this.nodes);
  }

  // ─── Interne : resize ─────────────────────────────────────

  private handleResize(): void {
    // Use canvas rect if available (browser), fallback to container (happy-dom tests)
    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : this.container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.requestRedraw();
  }

  // ─── Interne : boucle de rendu ────────────────────────────

  private startRenderLoop(): void {
    if (this.rafId !== null) return; // Already running
    const loop = () => {
      if (this.needsRedraw) {
        this.render();
        this.needsRedraw = false;
      }
      if (this.isSimulationRunning) {
        this.rafId = requestAnimationFrame(loop);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private render(): void {
    if (!this.colors) {
      return;
    }
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    // Clear
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = this.colors.bgApp;
    ctx.fillRect(0, 0, w, h);

    // Appliquer le transform
    ctx.save();
    ctx.translate(this.transform.x, this.transform.y);
    ctx.scale(this.transform.k, this.transform.k);

    // Dessiner les aretes (d'abord, sous les noeuds)
    this.renderLinks(ctx);

    // Dessiner les noeuds (par-dessus les aretes)
    this.renderNodes(ctx);

    ctx.restore();
  }

  private renderLinks(ctx: CanvasRenderingContext2D): void {
    if (!this.colors) return;
    const linkOptions: LinkRenderOptions = {
      colors: this.colors,
      highlightLinks: this._highlightLinks,
      isHoverActive: this._isHoverActive,
      pulsingLinks: this._pulsingLinks,
    };

    for (const link of this.links) {
      // After d3-force processes links, source/target may be node objects instead of strings
      const sourceNode =
        typeof link.source === 'object'
          ? (link.source as ForceGraphNode)
          : this.nodeMap.get(link.source);
      const targetNode =
        typeof link.target === 'object'
          ? (link.target as ForceGraphNode)
          : this.nodeMap.get(link.target);
      if (!sourceNode || !targetNode) continue;

      const sx = sourceNode.x ?? 0;
      const sy = sourceNode.y ?? 0;
      const tx = targetNode.x ?? 0;
      const ty = targetNode.y ?? 0;

      const color = getLinkColor(link, linkOptions);
      const width = getLinkWidth(link);
      const dash = getLinkDash(link);
      const arrowLen = getArrowLength(link);
      const curvature = getLinkCurvature(link);

      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = width / this.transform.k;
      ctx.setLineDash(dash ?? []);

      if (curvature > 0) {
        // Courbe quadratique
        const midX = (sx + tx) / 2;
        const midY = (sy + ty) / 2;
        const dx = tx - sx;
        const dy = ty - sy;
        const cpX = midX - dy * curvature;
        const cpY = midY + dx * curvature;
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(cpX, cpY, tx, ty);
      } else {
        ctx.moveTo(sx, sy);
        ctx.lineTo(tx, ty);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Fleche directionnelle
      if (arrowLen > 0) {
        this.drawArrow(ctx, sx, sy, tx, ty, arrowLen, color, curvature);
      }
    }
  }

  private drawArrow(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    arrowLen: number,
    color: string,
    curvature: number
  ): void {
    let angle: number;
    if (curvature > 0) {
      // Tangente a la courbe au point d'arrivee
      const midX = (sx + tx) / 2;
      const midY = (sy + ty) / 2;
      const dx = tx - sx;
      const dy = ty - sy;
      const cpX = midX - dy * curvature;
      const cpY = midY + dx * curvature;
      angle = Math.atan2(ty - cpY, tx - cpX);
    } else {
      angle = Math.atan2(ty - sy, tx - sx);
    }

    const nodeRadius = getNodeRadius(this._nodeSizeMultiplier);
    const arrowTipX = tx - Math.cos(angle) * nodeRadius;
    const arrowTipY = ty - Math.sin(angle) * nodeRadius;
    const scale = arrowLen / this.transform.k;

    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.moveTo(arrowTipX, arrowTipY);
    ctx.lineTo(
      arrowTipX - scale * Math.cos(angle - Math.PI / 6),
      arrowTipY - scale * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      arrowTipX - scale * Math.cos(angle + Math.PI / 6),
      arrowTipY - scale * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();
  }

  private renderNodes(ctx: CanvasRenderingContext2D): void {
    if (!this.colors) return;
    const nodeOptions: NodeRenderOptions = {
      colors: this.colors,
      selectedNodeId: this._selectedNodeId,
      centerNodeId: this._centerNodeId,
      highlightNodes: this._highlightNodes,
      isHoverActive: this._isHoverActive,
      nodeSizeMultiplier: this._nodeSizeMultiplier,
      nodeGroupColors: this._nodeGroupColors,
      expandableNodes: this._expandableNodes,
      collapsedNodes: this._collapsedNodes,
      m3SelectedNodeIds: this._m3SelectedNodeIds,
    };

    for (const node of this.nodes) {
      renderNode(node, ctx, this.transform.k, nodeOptions);
      // TS-007 EPIC-037 — Rendu des badges de maturité
      if (this.clusterBadges.size > 0) {
        const badge = this.clusterBadges.get(node.id);
        if (badge) {
          this.renderMaturityBadge(ctx, node, badge);
        }
      }
    }
  }

  /**
   * Dessine un petit badge coloré à côté d'un nœud pour indiquer la maturité du cluster.
   * - mature → vert #22C55E
   * - in_progress → jaune #EAB308
   * - immature → rouge #EF4444
   *
   * @see TS-007 EPIC-037
   */
  private renderMaturityBadge(
    ctx: CanvasRenderingContext2D,
    node: ForceGraphNode,
    badge: 'mature' | 'in_progress' | 'immature'
  ): void {
    const nx = node.x ?? 0;
    const ny = node.y ?? 0;
    const nodeRadius = getNodeRadius(this._nodeSizeMultiplier);
    const badgeRadius = Math.max(2, 3 / this.transform.k);
    const offset = nodeRadius + badgeRadius + 1;

    const colors: Record<'mature' | 'in_progress' | 'immature', string> = {
      mature: '#22C55E',
      in_progress: '#EAB308',
      immature: '#EF4444',
    };

    ctx.beginPath();
    ctx.arc(nx + offset, ny - offset, badgeRadius, 0, Math.PI * 2);
    ctx.fillStyle = colors[badge];
    ctx.fill();
  }

  // ─── Interne : conversion des donnees ─────────────────────

  private toForceNode(node: GraphNode): ForceGraphNode {
    const base: ForceGraphNode = {
      id: node.id,
      type: node.type,
      label: node.label,
      connectionCount: node.connectionCount,
    };
    if (node.type === 'note') {
      base.noteType = node.noteType;
    } else {
      base.aliases = node.aliases;
      base.confidence = node.confidence;
      base.mentionCount = node.mentionCount;
    }
    return base;
  }

  private toForceLink(edge: GraphEdge): ForceGraphLink {
    const base: ForceGraphLink = {
      source: edge.source,
      target: edge.target,
      edgeType: edge.edgeType,
      category: edge.category,
    };
    if (edge.edgeType === 'wikilink') {
      base.relationType = edge.relationType;
      base.maturity = edge.maturity;
    }
    if (edge.edgeType === 'concept_relation') {
      base.conceptRelationType = edge.relationType;
    }
    // TS-006 EPIC-037 — Champs bisociation pour le renderer
    if (edge.edgeType === 'bisociation') {
      const bisociationEdge = edge;
      base.rationale = bisociationEdge.rationale;
      base.bisociationConfidence = bisociationEdge.confidence;
      base.bisociationStatus = bisociationEdge.status;
      base.bisociationId = bisociationEdge.bisociationId;
    }
    // US-002 EPIC-OBS-009 — Champs duplicate pour le renderer
    if (edge.edgeType === 'duplicate') {
      const duplicateEdge = edge;
      base.similarity = duplicateEdge.similarity;
      base.duplicatePairId = duplicateEdge.duplicatePairId;
    }
    if ('label' in edge) {
      base.label = (edge as { label?: string }).label;
    }
    return base;
  }
}
