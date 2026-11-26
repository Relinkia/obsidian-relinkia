/**
 * PixiGraphEngine — Moteur de rendu WebGL pour le graphe de connaissances Obsidian.
 *
 * Remplace le rendu Canvas 2D de GraphEngine par PIXI.js v8 + pixi-viewport v6.
 * Pattern d'init async avec destroyed flag et deferred queue (ADR-036, SPIKE-074).
 *
 * @see TS-003 EPIC-046
 * @see ADR-036 — Pattern init async PIXI dans ItemView Obsidian
 * @see SPIKE-073 — Bundle size GO (+54.9 KB gzip avec platform:browser)
 */

import {
  Application,
  BitmapFont,
  BitmapText,
  Circle,
  Container,
  Graphics,
  Rectangle,
  Text,
} from 'pixi.js';
import { Viewport } from 'pixi-viewport';
import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
  type Simulation,
  type ForceLink,
} from 'd3-force';
import type {
  ThemeColors,
  GraphNode,
  GraphEdge,
  BisociationEdge,
  DuplicateEdge,
} from '../types/graph-types';
import { getArgumentativeRoleDescription, getArgumentativeRoleLabel } from '../types/graph-types';
import type {
  ForceGraphNode,
  ForceGraphLink,
  BisociationForceLink,
  InferredRelationForceLink,
  ArgumentativeForceLink,
} from '../renderers/renderer-types';
import {
  BASE_NODE_SIZE,
  DIMMING_OPACITY,
  getNodeOpacity,
  getNodeBorderStyle,
  getAnimationProps,
  computeAnimatedOpacity,
  computeValidationScale,
} from '../renderers/renderer-constants';
import {
  getLinkColor,
  getLinkWidth,
  getLinkDash,
  getArrowLength,
  conceptRelationTypeLabel,
} from '../renderers/link-renderers';
import type { LinkRenderOptions } from '../renderers/renderer-types';
import { getNodeRadius } from '../renderers/node-renderers';
import type { GraphForceParams } from '../config-panel/graph-force-types';
import type { ConceptLensData } from './graph-concept-lens-types';
import { COLLIDE_RADIUS, WARMUP_TICKS } from './graph-engine';
import { computeAdaptiveForceParams } from '../config-panel/graph-force-types';
import { t } from '../../i18n';

// ─── Type FrameworkPosition (extrait de graph-engine.ts pour découplage) ──
/**
 * Position normalisée d'un nœud dans le cadre analytique M3.
 * Dupliquée ici pour éviter le couplage d'import avec graph-engine.ts
 * qui sera supprimé après stabilisation.
 * @see WARN C5-3 REVIEW-TS-008
 */
export interface FrameworkPosition {
  nodeId: string;
  /** Position normalisée [-1, 1] sur l'axe horizontal */
  xNorm: number;
  /** Position normalisée [-1, 1] sur l'axe vertical */
  yNorm: number;
}

// ─── Utilitaire couleur CSS → PIXI ──────────────────────────

interface PixiColor {
  color: number; // 0xRRGGBB
  alpha: number; // 0-1
}

/**
 * Convertit HSL normalisé [0-1] en RGB [0-255].
 * @internal Exporté pour les tests unitaires.
 */
export function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  };
}

/**
 * Convertit une couleur CSS (rgba, hsla, hex) en { color, alpha } pour PIXI.
 * Supporte les formats retournés par getLinkColor() :
 * - rgba(r, g, b, a)
 * - hsla(h, s%, l%, a)
 * - #RRGGBB
 * @internal Exporté pour les tests unitaires.
 */
export function cssColorToPixi(css: string): PixiColor {
  // rgba(r, g, b, a)
  const rgbaMatch = css.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (rgbaMatch) {
    const r = parseInt(rgbaMatch[1], 10);
    const g = parseInt(rgbaMatch[2], 10);
    const b = parseInt(rgbaMatch[3], 10);
    const a = rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1;
    return { color: (r << 16) | (g << 8) | b, alpha: a };
  }

  // hsla(h, s%, l%, a)
  const hslaMatch = css.match(/^hsla?\((\d+),\s*([\d.]+)%,\s*([\d.]+)%(?:,\s*([\d.]+))?\)$/);
  if (hslaMatch) {
    const h = parseInt(hslaMatch[1], 10) / 360;
    const s = parseFloat(hslaMatch[2]) / 100;
    const l = parseFloat(hslaMatch[3]) / 100;
    const a = hslaMatch[4] !== undefined ? parseFloat(hslaMatch[4]) : 1;
    const { r, g, b } = hslToRgb(h, s, l);
    return { color: (r << 16) | (g << 8) | b, alpha: a };
  }

  // #RRGGBB
  if (css.startsWith('#') && css.length === 7) {
    const r = parseInt(css.slice(1, 3), 16);
    const g = parseInt(css.slice(3, 5), 16);
    const b = parseInt(css.slice(5, 7), 16);
    return { color: (r << 16) | (g << 8) | b, alpha: 1 };
  }

  // Fallback gris
  return { color: 0x4b5563, alpha: 0.6 };
}

/**
 * Convertit un hex string (#rrggbb) en nombre PIXI (0xRRGGBB).
 * Gère les formats rgba() et rgb() via delegation à cssColorToPixi().
 * @internal Exporté pour les tests unitaires.
 */
export function hexToPixiColor(hex: string): number {
  if (
    hex.startsWith('rgba(') ||
    hex.startsWith('rgb(') ||
    hex.startsWith('hsla(') ||
    hex.startsWith('hsl(')
  ) {
    return cssColorToPixi(hex).color;
  }
  if (hex.startsWith('#') && hex.length === 7) {
    return parseInt(hex.slice(1), 16);
  }
  return 0x666666; // fallback
}

/**
 * Extrait l'alpha d'une couleur rgba(). Retourne 1 si hex pur.
 * @internal Exporté pour les tests unitaires.
 */
export function extractAlpha(color: string): number {
  if (color.startsWith('rgba(')) {
    const parts = color.match(/[\d.]+/g);
    if (parts && parts.length >= 4) {
      return parseFloat(parts[3]);
    }
  }
  if (color.startsWith('hsla(')) {
    return cssColorToPixi(color).alpha;
  }
  return 1;
}

// ─── Constantes de rendu PIXI ───────────────────────────────

/** Plage de zoom viewport */
const MIN_SCALE = 0.05;
const MAX_SCALE = 5;

/** Padding pour zoomToFit */
const ZOOM_TO_FIT_PADDING = 40;

// ─── Constantes labels text fade (TS-006) ────────────────────

/**
 * Seuils de fade-in/out des labels — uniformes pour tous les types de nœuds,
 * alignés sur le comportement du graphe natif d'Obsidian.
 * - En dessous de FADE_MIN : labels invisibles (alpha = 0)
 * - Entre FADE_MIN et FADE_MAX : interpolation linéaire
 * - Au-dessus de FADE_MAX : pleinement visibles (alpha = 1)
 */
const LABEL_FADE_MIN = 1.0;
const LABEL_FADE_MAX = 1.8;
/** Offset vertical sous le noeud (px PIXI) */
const LABEL_Y_OFFSET = 4;
/** Taille de police des labels */
const LABEL_FONT_SIZE = 10;
/**
 * Résolution de rastérisation des labels — multiplicateur appliqué à `devicePixelRatio`.
 * Compense le zoom du viewport (MAX_SCALE = 5) : à zoom élevé, le bitmap initial du Text
 * est étiré par interpolation et devient flou. Une résolution plus élevée pré-rasterise
 * à plus haute densité de pixels. Coût mémoire = ratio² par label.
 */
const LABEL_RESOLUTION_MULTIPLIER = 4;
/** Nom de la BitmapFont installée */
const BITMAP_FONT_NAME = 'RelinkiaGraphLabel';
/**
 * Résolution de l'atlas BitmapFont. Un atlas plus dense reste net jusqu'à un zoom
 * proportionnel. Coût mémoire = ratio² mais l'atlas est partagé par tous les labels.
 */
const BITMAP_FONT_RESOLUTION = 4;
/** Seuil de bascule Text → BitmapText (nombre de noeuds) */
const BITMAP_TEXT_THRESHOLD = 500;

// ─── Constantes edge labels inferred (IMP-018) ───────────────
/** Taille de police des labels d'arêtes inférées */
const EDGE_LABEL_FONT_SIZE = 9;
/** Offset perpendiculaire au lien (px) pour éviter la superposition avec le trait */
const EDGE_LABEL_OFFSET = 6;

// ─── Constantes cadre analytique M3 (BUG-011) ───────────
/**
 * Facteur d'échelle fixe pour le positionnement des nœuds lors de l'application
 * d'un cadre analytique M3. Les positions normalisées [-1, 1] sont multipliées
 * par cette valeur pour donner des coordonnées monde suffisamment espacées
 * pour visualiser les pôles.
 *
 * @see BUG-011 — l'ancienne échelle relative (screenW * 0.8) produisait des
 *   positions dans la même zone que le layout naturel, rendant le repositionnement invisible.
 */
const FRAMEWORK_SCALE = 400;
/** Délai avant recadrage viewport après application d'un cadre (ms). */
const FRAMEWORK_ZOOM_DELAY_MS = 600;
/** Délai avant refroidissement simulation après application d'un cadre (ms). */
const FRAMEWORK_COOL_DELAY_MS = 800;

// ─── Constantes d'interaction (TS-007) ────────────────────

/** Seuil en pixels pour distinguer drag de clic (CA4). Identique à GraphInteractionHandler. */
const DRAG_THRESHOLD_PX = 3;
/** alphaTarget pendant le drag (maintient l'énergie de la simulation). */
const DRAG_ALPHA_TARGET = 0.3;
/** Distance max en pixels pour le hit-testing d'une arête (en espace graphe). */
const LINK_HIT_THRESHOLD_PX = 8;
/** Offset du tooltip par rapport au nœud (en pixels écran). */
const TOOLTIP_OFFSET_X = 12;
const TOOLTIP_OFFSET_Y = -8;
const TOOLTIP_MAX_LABEL_LENGTH = 40;

/**
 * Calcule l'alpha d'un label en fonction du zoom et des seuils de fade.
 * Retourne 0 si scale <= fadeMin, 1 si scale >= fadeMax, interpolation linéaire entre les deux.
 * @internal Exporté pour les tests unitaires.
 */
export function computeLabelAlpha(scale: number, fadeMin: number, fadeMax: number): number {
  if (scale <= fadeMin) return 0;
  if (scale >= fadeMax) return 1;
  return (scale - fadeMin) / (fadeMax - fadeMin);
}

/**
 * Moteur de rendu graphe WebGL basé sur PIXI.js v8 + pixi-viewport v6.
 *
 * Lifecycle :
 * 1. `new PixiGraphEngine(container)` — constructeur pur, pas de side-effects
 * 2. `await engine.init()` — init async PIXI, viewport, couches
 * 3. `engine.setData(...)` — peut être appelé avant/après init (deferred queue)
 * 4. `engine.destroy()` — cleanup complet, idempotent
 *
 * @see ADR-036 pour les scénarios de race condition
 */
export class PixiGraphEngine {
  // ─── PIXI instances ───────────────────────────────────────
  private app: Application | null = null;
  private viewport: Viewport | null = null;
  private linksLayer: Graphics | null = null;
  private nodesLayer: Container | null = null;
  private labelsLayer: Container | null = null;

  // ─── Simulation d3-force ──────────────────────────────────
  private simulation: Simulation<ForceGraphNode, ForceGraphLink> | null = null;

  // ─── Données du graphe ────────────────────────────────────
  private nodes: ForceGraphNode[] = [];
  private links: ForceGraphLink[] = [];
  private nodeMap: Map<string, ForceGraphNode> = new Map();
  private colors: ThemeColors | null = null;

  // ─── Node sprites ─────────────────────────────────────────
  private nodeSprites: Map<string, Graphics> = new Map();
  private nodeLabels: Map<string, Text | BitmapText> = new Map();
  private useBitmapText = false;
  /** Labels statiques sur les arêtes inférées (IMP-018) */
  private inferredLinkLabels: Map<string, Text> = new Map();

  // ─── Overlays (conservés de GraphEngine) ──────────────────
  private bisociationLinks: BisociationForceLink[] = [];
  private duplicateLinks: ForceGraphLink[] = [];
  private rawDuplicateEdges: DuplicateEdge[] = [];
  private inferredLinks: InferredRelationForceLink[] = [];
  private argumentativeLinks: ArgumentativeForceLink[] = [];
  private clusterBadges: Map<string, string> = new Map();
  private conceptLensData: ConceptLensData | null = null;
  private _isConceptLensActive = false;
  private _notesPoolNodes: ForceGraphNode[] | null = null;
  private _notesPoolLinks: ForceGraphLink[] | null = null;

  // ─── État d'interaction ───────────────────────────────────
  private selectedNodeId: string | null = null;
  private centerNodeId: string | null = null;
  private highlightNodes: Set<string> = new Set();
  private highlightLinks: Set<ForceGraphLink> = new Set();
  private isHoverActive = false;
  private pulsingLinks: Set<string> | undefined = undefined;
  private m3SelectedNodeIds: Set<string> = new Set();

  // ─── Interaction : hover (TS-007 T1) ─────────────────────
  private neighborMap: Map<string, Set<string>> = new Map();
  private linksByNode: Map<string, Set<ForceGraphLink>> = new Map();
  private hoveredNodeId: string | null = null;

  // ─── Interaction : drag (TS-007 T2) ─────────────────────
  private isDragging = false;
  private dragNodeId: string | null = null;
  private dragStartScreenX = 0;
  private dragStartScreenY = 0;
  /** Flag to prevent drag release from triggering false edge clicks (REVIEW KO C6-1). */
  private _dragJustEnded = false;

  // ─── Interaction : viewport handlers (TS-007 WARN C6-2) ─
  /** Stored reference for targeted .off() — avoids removeAllListeners (REVIEW KO C6-1). */
  private _viewportMoveHandler: ((event: { global: { x: number; y: number } }) => void) | null =
    null;
  private _viewportUpHandler: ((event: { global: { x: number; y: number } }) => void) | null = null;
  /** Flag to ensure viewport-level listeners are attached only once (REVIEW WARN C6-2). */
  private _viewportListenersAttached = false;

  // ─── Interaction : tooltip DOM (TS-007 T6) ──────────────
  private tooltipEl: HTMLElement | null = null;
  private useToulminTerminology = false;

  private currentLens: 'notes' | 'concepts' = 'notes';

  // ─── Config panel (IMP-012) ───────────────────────────────
  private nodeSizeMultiplier = 1.0;
  private nodeGroupColors: Map<string, string> = new Map();
  private expandableNodes: Set<string> = new Set();
  private collapsedNodes: Set<string> = new Set();

  // ─── Framework cool timer (BUG-011) ─────────────────────
  /** Timer guard pour le refroidissement différé post-framework. */
  private _frameworkCoolTimeout: ReturnType<typeof setTimeout> | null = null;

  // ─── Lifecycle flags (ADR-036) ────────────────────────────
  private _destroyed = false;
  private _ready = false;
  private _pendingCalls: Array<() => void> = [];
  private resizeObserver: ResizeObserver | null = null;

  // ─── Callbacks ────────────────────────────────────────────
  private onNodeClick: ((node: ForceGraphNode) => void) | null = null;
  private onArgumentativeLinkClick:
    | ((link: ArgumentativeForceLink, cx: number, cy: number) => void)
    | null = null;
  private onDuplicateLinkClick: ((link: ForceGraphLink, cx: number, cy: number) => void) | null =
    null;
  private onInferredLinkClick: ((link: ForceGraphLink, cx: number, cy: number) => void) | null =
    null;

  constructor(private container: HTMLElement) {}

  // ─── Propriété publique ───────────────────────────────────

  /** True si PIXI est initialisé et le moteur est opérationnel. */
  get isReady(): boolean {
    return this._ready && !this._destroyed;
  }

  /** Canvas PIXI (disponible uniquement après init). */
  get canvas(): HTMLCanvasElement | null {
    return (this.app?.canvas as HTMLCanvasElement) ?? null;
  }

  // ─── Init async (TS-003 CA1-CA5) ─────────────────────────

  /**
   * Initialise PIXI.Application, pixi-viewport et les 3 couches de rendu.
   * Doit être appelé depuis GraphView.onOpen() avec await.
   *
   * @see ADR-036 — Guard destroyed flag après chaque await
   */
  async init(): Promise<void> {
    // Guard 1 : destroy() appelé avant init()
    if (this._destroyed) return;

    const app = new Application();

    await app.init({
      backgroundAlpha: 0, // CA2 — fond CSS visible
      resolution: devicePixelRatio, // CA2
      antialias: true, // CA2
      preference: 'webgl',
    });

    // Guard 2 : destroy() appelé PENDANT await app.init()
    if (this._destroyed) {
      app.destroy(true, { children: true, texture: true });
      return;
    }

    this.app = app;

    // Créer le viewport pixi-viewport v6 (CA3)
    const { clientWidth: w, clientHeight: h } = this.container;
    const viewport = new Viewport({
      screenWidth: w,
      screenHeight: h,
      worldWidth: w * 4,
      worldHeight: h * 4,
      events: app.renderer.events,
    });
    viewport
      .drag()
      .pinch()
      .wheel()
      .decelerate()
      .clampZoom({ minScale: MIN_SCALE, maxScale: MAX_SCALE }); // CA3
    app.stage.addChild(viewport);
    this.viewport = viewport;

    // Créer les 3 couches dans l'ordre z (CA4)
    this.linksLayer = new Graphics();
    this.nodesLayer = new Container();
    this.labelsLayer = new Container();
    viewport.addChild(this.linksLayer);
    viewport.addChild(this.nodesLayer);
    viewport.addChild(this.labelsLayer);

    // Insérer le canvas dans le DOM
    this.container.appendChild(app.canvas);
    app.renderer.resize(w, h);

    // Listener viewport zoom → recalcul alpha labels (TS-006 T5)
    viewport.on('zoomed', () => this.updateLabelVisibility());

    // ResizeObserver (CA5)
    this.resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !this._ready) return;
      const { width: rw, height: rh } = entry.contentRect;
      if (rw === 0 || rh === 0) return;
      this.resize(rw, rh);
    });
    this.resizeObserver.observe(this.container);

    // Installer la BitmapFont pour les labels haute performance (TS-006 T6)
    this.installBitmapFont();

    // TS-007 T6 : créer le tooltip DOM
    this.tooltipEl = this.createTooltip();
    this.container.appendChild(this.tooltipEl);

    // TS-007 WARN C6-2 : attacher les listeners viewport globaux une seule fois dans init()
    this.attachViewportListeners();

    // Marquer prêt et vider la queue (ADR-036)
    this._ready = true;
    this.flushPendingCalls();
  }

  // ─── Resize (CA5) ────────────────────────────────────────

  /** Redimensionne le renderer et le viewport. Safe si appelé avant init. */
  resize(width: number, height: number): void {
    if (!this._ready || !this.app || !this.viewport) return;
    this.app.renderer.resize(width, height);
    this.viewport.resize(width, height);
  }

  // ─── Données du graphe ────────────────────────────────────

  /**
   * Charge les données complètes du graphe et lance la simulation.
   * Peut être appelé avant init() — la queue interne le bufferise.
   */
  setData(
    graphNodes: Array<GraphNode | ForceGraphNode>,
    graphEdges: Array<GraphEdge | ArgumentativeForceLink>,
    colors: ThemeColors
  ): void {
    if (this._destroyed) return;
    if (!this._ready) {
      this._pendingCalls.push(() => this.setData(graphNodes, graphEdges, colors));
      return;
    }

    this.colors = colors;
    this.nodes = graphNodes.map((n) => this.toForceNode(n));
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    this.links = graphEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    // Reset overlays
    this.bisociationLinks = [];
    this.duplicateLinks = [];
    this.rawDuplicateEdges = [];
    this.inferredLinks = [];

    this.initSimulation();
    this.syncNodeSprites();
    this.syncNodeLabels();
    this.buildNeighborMap();
    this.zoomToFit();
  }

  /**
   * Merge incrémental des données (préserve les positions).
   */
  mergeData(graphNodes: GraphNode[], graphEdges: GraphEdge[], colors: ThemeColors): void {
    if (this._destroyed) return;
    if (!this._ready) {
      this._pendingCalls.push(() => this.mergeData(graphNodes, graphEdges, colors));
      return;
    }

    if (!this.simulation) {
      this.setData(graphNodes, graphEdges, colors);
      return;
    }

    this.colors = colors;

    // Préserver les positions existantes
    const existingPositions = new Map(
      this.nodes.map((n) => [n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy }])
    );

    this.nodes = graphNodes.map((n) => {
      const fn = this.toForceNode(n);
      const prev = existingPositions.get(fn.id);
      if (prev) {
        fn.x = prev.x;
        fn.y = prev.y;
        fn.vx = prev.vx;
        fn.vy = prev.vy;
      }
      return fn;
    });
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    this.links = graphEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));

    this.simulation.nodes(this.nodes);
    const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    if (linkForce) {
      linkForce.links(this.links).id((d) => d.id);
    }

    this.syncNodeSprites();
    this.syncNodeLabels();
    this.buildNeighborMap();
  }

  /** Met à jour les couleurs du thème. */
  setColors(colors: ThemeColors): void {
    if (this._destroyed) return;
    if (!this._ready) {
      this._pendingCalls.push(() => this.setColors(colors));
      return;
    }
    this.colors = colors;
    this.redrawAllNodes();
  }

  /** Met à jour les paramètres de force sans réinit complète. */
  updateForceParams(params: GraphForceParams): void {
    if (this._destroyed || !this._ready || !this.simulation) return;
    const chargeForce = this.simulation.force<ReturnType<typeof forceManyBody>>('charge');
    chargeForce?.strength(params.chargeStrength);
    const linkForce = this.simulation.force<ForceLink<ForceGraphNode, ForceGraphLink>>('link');
    linkForce?.distance(params.linkDistance);
    this.simulation.alphaDecay(params.alphaDecay);
    this.simulation.alpha(0.3).restart();
  }

  // ─── Zoom ─────────────────────────────────────────────────

  /**
   * Zoom + pan le viewport pour centrer un nœud spécifique.
   * Utilisé lors d'une ouverture contextualisée (ex: "Voir dans le graphe" depuis
   * le panneau IA). Retourne true si le nœud a été trouvé et le viewport centré.
   *
   * @param nodeId - ID du nœud à centrer
   * @param targetScale - Zoom cible (défaut 2.0 — suffisant pour voir les labels)
   */
  zoomToNode(nodeId: string, targetScale = 2.0): boolean {
    if (!this._ready || !this.viewport) return false;
    const node = this.nodeMap.get(nodeId);
    if (!node || node.x === undefined || node.y === undefined) return false;

    const clamped = Math.max(MIN_SCALE, Math.min(targetScale, MAX_SCALE));
    this.viewport.setZoom(clamped, true);
    this.viewport.moveCenter(node.x, node.y);
    return true;
  }

  /** Ajuste le viewport pour afficher tous les nœuds. */
  zoomToFit(padding = ZOOM_TO_FIT_PADDING): void {
    if (!this._ready || !this.viewport || this.nodes.length === 0) return;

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
    const screenWidth = this.viewport.screenWidth;
    const screenHeight = this.viewport.screenHeight;

    const scale = Math.min(
      (screenWidth - 2 * padding) / graphWidth,
      (screenHeight - 2 * padding) / graphHeight,
      MAX_SCALE
    );
    const clampedScale = Math.max(MIN_SCALE, scale);

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    this.viewport.setZoom(clampedScale, true);
    this.viewport.moveCenter(cx, cy);
  }

  // ─── Coordonnées ──────────────────────────────────────────

  /** Convertit des coordonnées écran en coordonnées graphe (world). */
  screenToGraph(sx: number, sy: number): { x: number; y: number } {
    if (!this.viewport) return { x: sx, y: sy };
    const worldPos = this.viewport.toWorld(sx, sy);
    return { x: worldPos.x, y: worldPos.y };
  }

  /** Convertit des coordonnées graphe (world) en coordonnées écran. */
  graphToScreen(gx: number, gy: number): { x: number; y: number } {
    if (!this.viewport) return { x: gx, y: gy };
    const screenPos = this.viewport.toScreen(gx, gy);
    return { x: screenPos.x, y: screenPos.y };
  }

  // ─── Sélection et highlight ───────────────────────────────

  /** Sélectionne un nœud (anneau de sélection). */
  setSelectedNode(nodeId: string | null): void {
    this.selectedNodeId = nodeId;
    this.redrawAllNodes();
  }

  /** Définit le nœud central (mode local). */
  setCenterNode(nodeId: string | null): void {
    this.centerNodeId = nodeId;
    this.redrawAllNodes();
  }

  /** Définit les nœuds sélectionnés en mode M3. */
  setM3SelectedNodes(nodeIds: Set<string>): void {
    this.m3SelectedNodeIds = nodeIds;
    this.redrawAllNodes();
  }

  // ─── Callbacks ────────────────────────────────────────────

  setNodeClickCallback(cb: (node: ForceGraphNode) => void): void {
    this.onNodeClick = cb;
  }

  setArgumentativeLinkClickCallback(
    cb: (link: ArgumentativeForceLink, cx: number, cy: number) => void
  ): void {
    this.onArgumentativeLinkClick = cb;
  }

  setDuplicateLinkClickCallback(cb: (link: ForceGraphLink, cx: number, cy: number) => void): void {
    this.onDuplicateLinkClick = cb;
  }

  setInferredLinkClickCallback(cb: (link: ForceGraphLink, cx: number, cy: number) => void): void {
    this.onInferredLinkClick = cb;
  }

  /** Met à jour la lentille courante (influence le contenu du tooltip). */
  setCurrentLens(lens: 'notes' | 'concepts'): void {
    this.currentLens = lens;
  }

  /** Active/désactive la terminologie Toulmin dans les tooltips. */
  setToulminTerminology(active: boolean): void {
    this.useToulminTerminology = active;
  }

  /**
   * Met à jour les arêtes argumentatives utilisées pour le hit-testing et les tooltips.
   * Appelé depuis GraphView après applyArgumentativeDisplay.
   * @see TS-007 CA8
   */
  setArgumentativeEdges(edges: ArgumentativeForceLink[]): void {
    this.argumentativeLinks = edges;
  }

  // ─── API publique de compatibilité GraphView (TS-008) ──────

  /** Retourne les nœuds du graphe courant. */
  getNodes(): ForceGraphNode[] {
    return this.nodes;
  }

  /** Retourne les liens du graphe courant. */
  getLinks(): ForceGraphLink[] {
    return this.links;
  }

  /** Retourne la map nodeId → ForceGraphNode. */
  getNodeMap(): Map<string, ForceGraphNode> {
    return this.nodeMap;
  }

  /** Retourne le canvas PIXI (ou null si pas encore initialisé). */
  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  /** Définit les nœuds à surligner (mode hover / workbench highlight). */
  setHighlightNodes(nodes: Set<string>): void {
    if (this._destroyed || !this._ready) return;
    this.highlightNodes = nodes;
    this.redrawAllNodes();
  }

  /** Définit les liens à surligner. */
  setHighlightLinks(links: Set<ForceGraphLink>): void {
    if (this._destroyed || !this._ready) return;
    this.highlightLinks = links;
    this.redrawAllNodes();
  }

  /** Active/désactive le mode hover (dimming des nœuds non surlignés). */
  setIsHoverActive(active: boolean): void {
    if (this._destroyed || !this._ready) return;
    this.isHoverActive = active;
    this.redrawAllNodes();
  }

  /** Met à jour le multiplicateur de taille des nœuds. */
  setNodeSizeMultiplier(m: number): void {
    if (this._destroyed || !this._ready) return;
    this.nodeSizeMultiplier = m;
    this.redrawAllNodes();
    this.syncNodeLabels();
  }

  /** Met à jour les couleurs de groupe par nœud. */
  setNodeGroupColors(colors: Map<string, string>): void {
    if (this._destroyed || !this._ready) return;
    this.nodeGroupColors = colors;
    this.redrawAllNodes();
  }

  /** Définit les liens pulsants (bisociations). */
  setPulsingLinks(links: Set<string> | undefined): void {
    if (this._destroyed || !this._ready) return;
    this.pulsingLinks = links;
  }

  /** Définit les nœuds expandables (mode arbre). */
  setExpandableNodes(nodes: Set<string>): void {
    if (this._destroyed || !this._ready) return;
    this.expandableNodes = nodes;
    this.redrawAllNodes();
  }

  /** Définit les nœuds collapsés (mode arbre). */
  setCollapsedNodes(nodes: Set<string>): void {
    if (this._destroyed || !this._ready) return;
    this.collapsedNodes = nodes;
    this.redrawAllNodes();
  }

  /** Réchauffe la simulation d3-force (augmente alphaTarget pour repositionner). */
  reheatSimulation(): void {
    if (!this.simulation || this._destroyed || !this._ready) return;
    this.simulation.alphaTarget(DRAG_ALPHA_TARGET).restart();
  }

  /** Refroidit la simulation (alphaTarget → 0, convergence naturelle). */
  coolSimulation(): void {
    if (!this.simulation || this._destroyed || !this._ready) return;
    this.simulation.alphaTarget(0);
  }

  /**
   * Alias setBisociationLinks → setBisociations.
   * Nom utilisé par GraphView.applyBisociationOverlay.
   */
  setBisociationLinks(edges: BisociationEdge[]): void {
    this.setBisociations(edges);
  }

  /**
   * Alias setDuplicateLinks → setDuplicates.
   * Nom utilisé par GraphView.applyDuplicateOverlay.
   */
  setDuplicateLinks(edges: DuplicateEdge[]): void {
    this.setDuplicates(edges);
  }

  /**
   * Supprime une arête inférée par ses IDs source/target concept.
   */
  removeInferredLink(sourceConceptId: string, targetConceptId: string): void {
    if (this._destroyed || !this._ready) return;
    this.inferredLinks = this.inferredLinks.filter(
      (l) => !(l.sourceConceptId === sourceConceptId && l.targetConceptId === targetConceptId)
    );
    this.redrawLinks();
  }

  /**
   * Force le redessin complet (nœuds + liens).
   * Appelé après des changements d'état visuels (highlight, workbench actions).
   */
  requestRedraw(): void {
    if (this._destroyed || !this._ready) return;
    this.redrawAllNodes();
    this.redrawLinks();
  }

  /**
   * Alias setM3SelectedNodeIds → setM3SelectedNodes.
   */
  setM3SelectedNodeIds(ids: Set<string>): void {
    this.setM3SelectedNodes(ids);
  }

  /**
   * Réinitialise la sélection M3. Alias de setM3SelectedNodes(new Set()).
   * Nom utilisé par GraphView.applyWorkbenchMode quand on quitte M3.
   */
  clearM3Selection(): void {
    this.setM3SelectedNodes(new Set());
  }

  /**
   * No-op — PIXI utilise le hit-testing natif via pixi-viewport.
   * Conservé comme stub pour compatibilité GraphView (mode arbre).
   * @see WARN C2-1 REVIEW-TS-008
   */
  updateQuadtree(): void {
    // no-op — hit-testing natif PIXI
  }

  /**
   * Alias renderNotesLens → restoreNotesLens.
   * Nom utilisé par GraphView.applyLensToEngine et applyWorkbenchMode.
   * @see KO C6-1 REVIEW-TS-008
   */
  renderNotesLens(): void {
    this.restoreNotesLens();
  }

  // ─── Concept Lens (TS-007 EPIC-OBS-009) ───────────────────

  /**
   * Bascule en mode lentille Concepts.
   * Lit les données depuis conceptLensData (stockées par updateConceptLensData).
   * Sauvegarde le pool notes pour restauration ultérieure via restoreNotesLens.
   *
   * Peut être appelée avec des arguments explicites (usage interne) ou sans arguments
   * (usage GraphView — lit depuis this.conceptLensData).
   *
   * @see TS-008 EPIC-046 — signature alignée sur GraphEngine (no-args)
   */
  renderConceptLens(): void;
  renderConceptLens(
    conceptNodes: ForceGraphNode[],
    conceptLinks: ForceGraphLink[],
    inferredLinks: InferredRelationForceLink[]
  ): void;
  renderConceptLens(
    conceptNodes?: ForceGraphNode[],
    conceptLinks?: ForceGraphLink[],
    inferredLinks?: InferredRelationForceLink[]
  ): void {
    if (this._destroyed || !this._ready) return;

    // Résoudre les données : arguments explicites ou conceptLensData
    let resolvedConceptNodes: ForceGraphNode[];
    let resolvedConceptLinks: ForceGraphLink[];
    let resolvedInferredLinks: InferredRelationForceLink[];

    if (conceptNodes !== undefined && conceptLinks !== undefined && inferredLinks !== undefined) {
      // Appel avec arguments explicites
      resolvedConceptNodes = conceptNodes;
      resolvedConceptLinks = conceptLinks;
      resolvedInferredLinks = inferredLinks;
    } else if (this.conceptLensData) {
      // Appel sans arguments — lire depuis conceptLensData (pattern GraphEngine)
      resolvedConceptNodes = this.conceptLensData.conceptNodes.map((cn) => ({
        id: cn.id,
        type: 'concept' as const,
        label: cn.label,
        connectionCount: cn.sourceNoteIds?.length ?? 0,
      }));
      resolvedConceptLinks = this.conceptLensData.inferredEdges
        .filter((e) => e.type === 'concept_mention')
        .map((e) => ({
          source: e.source,
          target: e.target,
          edgeType: 'concept_mention' as const,
          category: 'note-concept' as const,
        }));
      resolvedInferredLinks = this.conceptLensData.inferredEdges
        .filter((e) => e.type !== 'concept_mention')
        .map((e) => ({
          source: e.source,
          target: e.target,
          edgeType: 'inferred_relation' as const,
          sourceConceptId: e.source,
          targetConceptId: e.target,
          strength: 0.8,
          category: 'concept-concept' as const,
          conceptRelationType: e.type, // IMP-018 : propager le type de relation
          justification: e.justification, // IMP-018 : propager la justification
        }));
    } else {
      // Pas de données — ne rien faire
      return;
    }

    // Sauvegarder le pool notes pour la restauration (uniquement si pas déjà sauvegardé)
    if (!this._isConceptLensActive) {
      this._notesPoolNodes = [...this.nodes];
      this._notesPoolLinks = [...this.links];
    }
    this._isConceptLensActive = true;

    this.nodes = resolvedConceptNodes;
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    this.links = resolvedConceptLinks;
    this.inferredLinks = resolvedInferredLinks;

    this.initSimulation();
    this.syncNodeSprites();
    this.syncNodeLabels();
    this.syncInferredLinkLabels(); // IMP-018
    this.buildNeighborMap();
    this.zoomToFit();
  }

  /** Restaure le mode Notes après la lentille Concepts. */
  restoreNotesLens(): void {
    if (this._destroyed || !this._ready) return;
    if (!this._notesPoolNodes || !this._notesPoolLinks) return;

    this.nodes = this._notesPoolNodes;
    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    this.links = this._notesPoolLinks;
    this.inferredLinks = [];
    this._isConceptLensActive = false;
    this._notesPoolNodes = null;
    this._notesPoolLinks = null;

    this.initSimulation();
    this.syncNodeSprites();
    this.syncNodeLabels();
    this.syncInferredLinkLabels(); // IMP-018 : nettoyage des labels inférés
    this.buildNeighborMap();
    this.zoomToFit();
  }

  /** Met à jour les données de la lentille Concepts (WS realtime). */
  updateConceptLensData(data: ConceptLensData): void {
    if (this._destroyed || !this._ready) return;
    this.conceptLensData = data;
  }

  // ─── Overlays ─────────────────────────────────────────────

  /** Définit les bisociations affichées. */
  setBisociations(bisociationEdges: BisociationEdge[]): void {
    if (this._destroyed || !this._ready) return;
    this.bisociationLinks = bisociationEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toBisociationForceLink(e));
  }

  /** Définit les doublons affichés. */
  setDuplicates(duplicateEdges: DuplicateEdge[]): void {
    if (this._destroyed || !this._ready) return;
    this.rawDuplicateEdges = duplicateEdges;
    this.duplicateLinks = duplicateEdges
      .filter((e) => this.nodeMap.has(e.source) && this.nodeMap.has(e.target))
      .map((e) => this.toForceLink(e));
  }

  /**
   * Définit les badges de maturité des clusters.
   * Accepte le format tableau de GraphView (Array<{ nodeIds, badge }>).
   * Construit une Map nodeId → badge pour un rendu efficace.
   *
   * @see TS-008 EPIC-046 — signature alignée sur GraphEngine
   */
  setClusterBadges(
    badges: Array<{ nodeIds: string[]; badge: 'mature' | 'in_progress' | 'immature' }>
  ): void {
    if (this._destroyed || !this._ready) return;
    this.clusterBadges.clear();
    for (const cluster of badges) {
      for (const nodeId of cluster.nodeIds) {
        this.clusterBadges.set(nodeId, cluster.badge);
      }
    }
    this.redrawAllNodes();
  }

  /** Supprime les badges de cluster. */
  clearClusterBadges(): void {
    this.clusterBadges.clear();
  }

  // ─── Framework analytique (M3) ────────────────────────────

  /**
   * Applique un cadre analytique M3.
   * Les positions normalisées [-1, 1] sont converties en coordonnées monde
   * via un facteur d'échelle fixe (FRAMEWORK_SCALE).
   * Réchauffe la simulation, recadre le viewport, et planifie la convergence.
   *
   * @param positions - Liste des positions normalisées par nœud
   * @see TS-008 EPIC-046 — port de GraphEngine.applyFramework()
   * @see BUG-011 — correctif échelle + zoomToFit + coolSimulation
   */
  applyFramework(positions: FrameworkPosition[]): void {
    if (this._destroyed || !this._ready || !this.viewport) return;

    // Annuler un éventuel cool/zoom en cours (enchaînement de cadres)
    if (this._frameworkCoolTimeout !== null) {
      clearTimeout(this._frameworkCoolTimeout);
      this._frameworkCoolTimeout = null;
    }

    for (const pos of positions) {
      const node = this.nodeMap.get(pos.nodeId);
      if (!node) continue;
      node.fx = pos.xNorm * FRAMEWORK_SCALE;
      node.fy = pos.yNorm * FRAMEWORK_SCALE;
    }

    this.reheatSimulation();

    // Recadrer le viewport après que les nœuds aient migré vers leurs fx/fy
    setTimeout(() => {
      if (!this._destroyed) this.zoomToFit();
    }, FRAMEWORK_ZOOM_DELAY_MS);

    // Refroidir la simulation pour convergence (alphaTarget → 0)
    this._frameworkCoolTimeout = setTimeout(() => {
      if (!this._destroyed) this.coolSimulation();
      this._frameworkCoolTimeout = null;
    }, FRAMEWORK_COOL_DELAY_MS);
  }

  /**
   * Réinitialise le cadre analytique M3 en libérant toutes les positions forcées.
   * Les nœuds reprennent leur comportement force-directed normal.
   *
   * @see TS-008 EPIC-046 — port de GraphEngine.clearFramework()
   * @see BUG-011 — ajout coolSimulation différé pour convergence
   */
  clearFramework(): void {
    if (this._destroyed || !this._ready) return;

    // Annuler un éventuel cool en cours
    if (this._frameworkCoolTimeout !== null) {
      clearTimeout(this._frameworkCoolTimeout);
      this._frameworkCoolTimeout = null;
    }

    for (const node of this.nodes) {
      node.fx = undefined;
      node.fy = undefined;
    }

    this.reheatSimulation();

    // Recadrer et refroidir comme pour applyFramework
    setTimeout(() => {
      if (!this._destroyed) this.zoomToFit();
    }, FRAMEWORK_ZOOM_DELAY_MS);

    this._frameworkCoolTimeout = setTimeout(() => {
      if (!this._destroyed) this.coolSimulation();
      this._frameworkCoolTimeout = null;
    }, FRAMEWORK_COOL_DELAY_MS);
  }

  // ─── Simulation d3-force ──────────────────────────────────

  private initSimulation(): void {
    if (this.simulation) {
      this.simulation.stop();
    }

    // Paramètres adaptés au nombre de nœuds : aère les graphes denses sans dégrader
    // les petits. L'utilisateur peut ensuite ajuster via le config panel (updateForceParams).
    const adaptive = computeAdaptiveForceParams(this.nodes.length);

    this.simulation = forceSimulation<ForceGraphNode>(this.nodes)
      .force('charge', forceManyBody().strength(adaptive.chargeStrength))
      .force(
        'link',
        forceLink<ForceGraphNode, ForceGraphLink>(this.links)
          .id((d) => d.id)
          .distance(adaptive.linkDistance)
      )
      .force('center', forceCenter(0, 0))
      .force('collide', forceCollide<ForceGraphNode>(COLLIDE_RADIUS))
      .alphaDecay(adaptive.alphaDecay)
      .on('tick', () => this.onSimulationTick());

    // Warmup synchrone
    for (let i = 0; i < WARMUP_TICKS; i++) {
      this.simulation.tick();
    }
  }

  /** Appelé à chaque tick de simulation — repositionne sprites et redessin liens. */
  private onSimulationTick(): void {
    if (this._destroyed || !this._ready) return;

    // Repositionner les sprites des nœuds
    for (const node of this.nodes) {
      const sprite = this.nodeSprites.get(node.id);
      if (sprite && node.x !== undefined && node.y !== undefined) {
        sprite.x = node.x;
        sprite.y = node.y;
      }
      const label = this.nodeLabels.get(node.id);
      if (label && node.x !== undefined && node.y !== undefined) {
        label.x = node.x;
        label.y = node.y + BASE_NODE_SIZE * this.nodeSizeMultiplier + LABEL_Y_OFFSET;
      }
    }

    // Redessiner les liens
    this.redrawLinks();
  }

  // ─── Synchronisation sprites ──────────────────────────────

  /** Synchronise la couche nodesLayer avec les nœuds courants. */
  private syncNodeSprites(): void {
    if (!this.nodesLayer) return;

    // Supprimer les sprites obsolètes
    const currentIds = new Set(this.nodes.map((n) => n.id));
    for (const [id, sprite] of this.nodeSprites) {
      if (!currentIds.has(id)) {
        this.nodesLayer.removeChild(sprite);
        sprite.destroy();
        this.nodeSprites.delete(id);
      }
    }

    // Créer ou mettre à jour les sprites
    const hitRadius = getNodeRadius(this.nodeSizeMultiplier) * 1.5;
    for (const node of this.nodes) {
      let sprite = this.nodeSprites.get(node.id);
      if (!sprite) {
        sprite = new Graphics();
        sprite.eventMode = 'static';
        sprite.cursor = 'pointer';
        this.nodesLayer.addChild(sprite);
        this.nodeSprites.set(node.id, sprite);
      }

      // Hit area élargie pour faciliter le hover (Graphics seul fait du hit-testing
      // au pixel près sur la forme dessinée, ce qui rend les petits nœuds difficiles à cibler).
      sprite.hitArea = new Circle(0, 0, hitRadius);

      // Dessiner le nœud (sera détaillé en TS-005)
      this.drawNode(sprite, node);

      // Positionner
      if (node.x !== undefined && node.y !== undefined) {
        sprite.x = node.x;
        sprite.y = node.y;
      }
    }

    // TS-007 : attacher les listeners d'interaction sur les sprites (T1, T2, T3)
    this.attachHoverListeners();
    this.attachDragListeners();
    this.attachClickListeners();
  }

  /**
   * Synchronise la couche labelsLayer avec les nœuds courants.
   * Bascule entre Text (< 500 nœuds) et BitmapText (>= 500 nœuds) pour la performance.
   * @see TS-006 T2
   */
  private syncNodeLabels(): void {
    if (!this.labelsLayer) return;

    const shouldUseBitmap = this.nodes.length > BITMAP_TEXT_THRESHOLD;

    // Si le mode change (Text → BitmapText ou inverse), purger tous les labels
    if (shouldUseBitmap !== this.useBitmapText) {
      for (const [, label] of this.nodeLabels) {
        this.labelsLayer.removeChild(label);
        label.destroy();
      }
      this.nodeLabels.clear();
      this.useBitmapText = shouldUseBitmap;
    }

    // Supprimer les labels orphelins
    const currentIds = new Set(this.nodes.map((n) => n.id));
    for (const [id, label] of this.nodeLabels) {
      if (!currentIds.has(id)) {
        this.labelsLayer.removeChild(label);
        label.destroy();
        this.nodeLabels.delete(id);
      }
    }

    // Créer ou mettre à jour les labels
    for (const node of this.nodes) {
      let label = this.nodeLabels.get(node.id);
      if (!label) {
        label = this.createLabel(node);
        this.labelsLayer.addChild(label);
        this.nodeLabels.set(node.id, label);
      } else {
        label.text = node.label;
      }

      // Positionner
      if (node.x !== undefined && node.y !== undefined) {
        label.x = node.x;
        label.y = node.y + BASE_NODE_SIZE * this.nodeSizeMultiplier + LABEL_Y_OFFSET;
      }
    }

    this.updateLabelVisibility();
  }

  /**
   * Synchronise les labels statiques sur les arêtes inférées (lentille Concepts).
   * Crée/détruit les labels Text en fonction du tableau `inferredLinks`.
   * Le positionnement est fait dans `redrawLinks()` car il dépend des positions des nœuds.
   * @see IMP-018
   */
  private syncInferredLinkLabels(): void {
    if (!this.labelsLayer) return;

    // Construire les clés attendues
    const expectedKeys = new Set<string>();
    for (const link of this.inferredLinks) {
      const key = `${link.source}->${link.target}`;
      expectedKeys.add(key);
    }

    // Supprimer les labels orphelins
    for (const [key, label] of this.inferredLinkLabels) {
      if (!expectedKeys.has(key)) {
        this.labelsLayer.removeChild(label);
        label.destroy();
        this.inferredLinkLabels.delete(key);
      }
    }

    // Créer les labels manquants
    for (const link of this.inferredLinks) {
      const key = `${link.source}->${link.target}`;
      if (this.inferredLinkLabels.has(key)) continue;

      const crt = link.conceptRelationType;
      const typeLabel = crt ? conceptRelationTypeLabel(crt) : '';
      if (!typeLabel) continue; // pas de label si type inconnu

      const label = new Text({
        text: typeLabel,
        style: {
          fontSize: EDGE_LABEL_FONT_SIZE,
          fill: this.colors?.textMuted ?? '#a1a1aa',
          fontFamily: 'Inter, system-ui, sans-serif',
        },
        resolution: devicePixelRatio * LABEL_RESOLUTION_MULTIPLIER,
      });
      label.anchor.set(0.5, 0.5);
      label.eventMode = 'none';
      this.labelsLayer.addChild(label);
      this.inferredLinkLabels.set(key, label);
    }
  }

  /**
   * Crée un label Text ou BitmapText selon le mode actif.
   * @see TS-006 T3
   */
  private createLabel(node: ForceGraphNode): Text | BitmapText {
    if (this.useBitmapText) {
      const label = new BitmapText({
        text: node.label,
        style: {
          fontFamily: BITMAP_FONT_NAME,
          fontSize: LABEL_FONT_SIZE,
        },
      });
      label.anchor.set(0.5, 0);
      label.eventMode = 'none';
      return label;
    }

    const label = new Text({
      text: node.label,
      style: {
        fontSize: LABEL_FONT_SIZE,
        fill: this.colors?.textPrimary ?? '#dcddde',
        fontFamily: 'Inter, system-ui, sans-serif',
      },
      // Pré-rasteriser à plus haute résolution pour rester net au zoom (MAX_SCALE = 5).
      // Sans ça, le bitmap initial est étiré par interpolation et devient flou.
      resolution: devicePixelRatio * LABEL_RESOLUTION_MULTIPLIER,
    });
    label.anchor.set(0.5, 0);
    label.eventMode = 'none';
    return label;
  }

  /**
   * Recalcule l'alpha et la visibilité de chaque label en fonction du zoom viewport.
   * Seuils différenciés par type de nœud (concepts vs notes).
   * Les nœuds highlighted ou sélectionnés sont toujours visibles (alpha = 1).
   * @see TS-006 T4
   */
  private updateLabelVisibility(): void {
    if (!this.viewport) return;

    const scale = this.viewport.scale.x;

    for (const node of this.nodes) {
      const label = this.nodeLabels.get(node.id);
      if (!label) continue;

      const isHighlighted = this.isHoverActive && this.highlightNodes.has(node.id);
      const isSelected = this.selectedNodeId === node.id;
      const isDimmed = this.isHoverActive && !isHighlighted && !isSelected;

      if (isHighlighted || isSelected) {
        label.alpha = 1;
        label.visible = true;
        continue;
      }

      // Seuils uniformes pour tous les types (aligné Obsidian natif)
      const baseAlpha = computeLabelAlpha(scale, LABEL_FADE_MIN, LABEL_FADE_MAX);
      // Pendant un hover, atténuer aussi les labels non connectés pour cohérence
      // visuelle avec le dimming des sprites (sinon les labels restent nets).
      const alpha = isDimmed ? baseAlpha * DIMMING_OPACITY : baseAlpha;

      label.alpha = alpha;
      label.visible = alpha > 0; // Optimisation : nœud invisible n'est pas rendu par PIXI
    }
  }

  /**
   * Installe la BitmapFont pour les labels haute performance (> 500 nœuds).
   * @see TS-006 T6
   */
  private installBitmapFont(): void {
    BitmapFont.install({
      name: BITMAP_FONT_NAME,
      style: {
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: LABEL_FONT_SIZE,
        fill: '#e2e8f0',
      },
      // Résolution ×4 pour rester net jusqu'à zoom 4× (MAX_SCALE = 5).
      // Atlas plus lourd mais partagé par tous les labels — coût mémoire fixe.
      resolution: BITMAP_FONT_RESOLUTION,
      chars: [
        [' ', '~'], // ASCII imprimable
        ['\u00C0', '\u024F'], // Latin étendu (accents FR)
      ],
    });
  }

  // ─── Rendu nœuds PIXI (TS-005 CA1-CA10) ────────────────────

  /**
   * Dessine un nœud complet sur son Graphics sprite.
   * Porte la logique de renderNode() (Canvas 2D) vers PIXI.Graphics.
   *
   * Ordre de dessin (z-order via l'ordre d'appel) :
   * 1. Halo central (mode local) — cercle/losange semi-transparent sous le nœud
   * 2. Anneau M3 (multi-sélection) — contour amber
   * 3. Anneau de sélection — contour accentPrimary
   * 4. Forme principale — cercle ou losange rempli
   * 5. Bordure pointillée concepts IA (confidence < 1.0)
   * 6. Indicateur expand/collapse (mode arbre)
   */
  private drawNode(sprite: Graphics, node: ForceGraphNode): void {
    sprite.clear();
    if (!this.colors) return;

    const radius = getNodeRadius(this.nodeSizeMultiplier);
    const isHighlighted = this.highlightNodes.has(node.id);
    const isDimmed = this.isHoverActive && !isHighlighted;
    const isSelected = this.selectedNodeId === node.id;
    const isCenter = this.centerNodeId === node.id;
    const isM3Selected = this.m3SelectedNodeIds.has(node.id);

    // --- Opacité R3 + animations R5 ---
    const baseOpacity = getNodeOpacity(node);
    const isOrphan = node.connectionCount === 0;
    const opacity = isOrphan ? baseOpacity * 0.6 : baseOpacity;
    const animProps = getAnimationProps(node);
    const animatedOpacity = computeAnimatedOpacity(opacity, animProps);
    const validationScale = computeValidationScale(animProps);
    const animatedRadius = radius * validationScale;

    // --- Couleur résolue ---
    const fillColor = this.resolveNodeFillColor(node);

    // 1. Halo central
    if (isCenter && !isDimmed) {
      this.drawCenterHalo(sprite, node, animatedRadius);
    }

    // 2. Anneau M3
    if (isM3Selected) {
      this.drawM3Ring(sprite, node, animatedRadius);
    }

    // 3. Anneau de sélection
    if (isSelected) {
      this.drawSelectionRing(sprite, node, animatedRadius);
    }

    // 4. Forme principale
    this.drawNodeShape(sprite, node, animatedRadius, fillColor);

    // 5. Bordure pointillée concepts IA
    const borderStyle = getNodeBorderStyle(node);
    if (borderStyle && !isDimmed) {
      this.drawDashedBorder(sprite, node, animatedRadius, fillColor, animatedOpacity);
    }

    // 6. Indicateur expand/collapse
    if (this.expandableNodes.has(node.id)) {
      this.drawExpandIndicator(sprite, node, animatedRadius);
    }

    // Opacité globale du sprite (dimming hover)
    sprite.alpha = isDimmed ? DIMMING_OPACITY : 1.0;
  }

  /** Dessine la forme principale du nœud (cercle ou losange). */
  private drawNodeShape(
    sprite: Graphics,
    node: ForceGraphNode,
    radius: number,
    fillColor: number
  ): void {
    if (node.type === 'concept') {
      sprite.poly(
        [
          { x: 0, y: -radius },
          { x: radius, y: 0 },
          { x: 0, y: radius },
          { x: -radius, y: 0 },
        ],
        true
      );
      // hitArea pour les losanges — critique pour TS-007 interactions (REVIEW WARN)
      sprite.hitArea = new Rectangle(-radius, -radius, radius * 2, radius * 2);
    } else {
      sprite.circle(0, 0, radius);
    }
    sprite.fill(fillColor);
  }

  /**
   * Résout la couleur de remplissage d'un nœud.
   * Porte la logique inline de renderNode() lignes 123-125 (Canvas 2D).
   *
   * Design D1 : en PIXI, la couleur (nombre 0xRRGGBB) et l'opacité (sprite.alpha)
   * sont séparées. Le dimming se fait via sprite.alpha dans drawNode().
   */
  private resolveNodeFillColor(node: ForceGraphNode): number {
    if (!this.colors) return 0x666666;

    const groupColor = this.nodeGroupColors.get(node.id);
    const baseColor =
      groupColor ?? (node.type === 'concept' ? this.colors.accentPrimary : this.colors.textFaint);

    return hexToPixiColor(baseColor);
  }

  /** Anneau de sélection autour du nœud sélectionné. */
  private drawSelectionRing(sprite: Graphics, node: ForceGraphNode, radius: number): void {
    if (!this.colors) return;
    const ringRadius = radius + 2;
    if (node.type === 'concept') {
      sprite.poly(
        [
          { x: 0, y: -ringRadius },
          { x: ringRadius, y: 0 },
          { x: 0, y: ringRadius },
          { x: -ringRadius, y: 0 },
        ],
        true
      );
    } else {
      sprite.circle(0, 0, ringRadius);
    }
    sprite.stroke({
      width: 2,
      color: hexToPixiColor(this.colors.accentPrimary),
    });
  }

  /** Anneau M3 multi-sélection (amber). */
  private drawM3Ring(sprite: Graphics, node: ForceGraphNode, radius: number): void {
    const ringRadius = radius + 4;
    if (node.type === 'concept') {
      sprite.poly(
        [
          { x: 0, y: -ringRadius },
          { x: ringRadius, y: 0 },
          { x: 0, y: ringRadius },
          { x: -ringRadius, y: 0 },
        ],
        true
      );
    } else {
      sprite.circle(0, 0, ringRadius);
    }
    sprite.stroke({
      width: 2.5,
      color: 0xf59e0b, // amber-400
    });
  }

  /** Halo pour le nœud central (mode local). */
  private drawCenterHalo(sprite: Graphics, node: ForceGraphNode, radius: number): void {
    const haloRadius = radius + 4;
    if (node.type === 'concept') {
      sprite.poly(
        [
          { x: 0, y: -haloRadius },
          { x: haloRadius, y: 0 },
          { x: 0, y: haloRadius },
          { x: -haloRadius, y: 0 },
        ],
        true
      );
    } else {
      sprite.circle(0, 0, haloRadius);
    }
    sprite.fill({ color: 0xfbbf24, alpha: 0.3 }); // amber-400 @ 30% — cohérent avec ORGANIC_CENTER_HALO_COLOR
  }

  /**
   * Bordure pointillée pour les concepts IA non validés (confidence < 1.0).
   *
   * PIXI.Graphics v8 ne supporte pas nativement setLineDash().
   * Décision D3 : contour plein alpha 0.5 pour TS-005 (pragmatisme).
   * Un vrai pointillé pourra être ajouté plus tard via segments manuels si requis.
   */
  private drawDashedBorder(
    sprite: Graphics,
    node: ForceGraphNode,
    radius: number,
    _fillColor: number,
    animatedOpacity: number
  ): void {
    if (!this.colors) return;
    const groupColor = this.nodeGroupColors.get(node.id);
    const baseColor =
      groupColor ?? (node.type === 'concept' ? this.colors.accentPrimary : this.colors.textFaint);

    if (node.type === 'concept') {
      sprite.poly(
        [
          { x: 0, y: -radius },
          { x: radius, y: 0 },
          { x: 0, y: radius },
          { x: -radius, y: 0 },
        ],
        true
      );
    } else {
      sprite.circle(0, 0, radius);
    }
    sprite.stroke({
      width: 1,
      color: hexToPixiColor(baseColor),
      alpha: animatedOpacity * 0.5,
    });
  }

  /**
   * Indicateur expand/collapse (mode arbre).
   * Petit cercle avec + ou - au-dessus du nœud.
   */
  private drawExpandIndicator(sprite: Graphics, node: ForceGraphNode, radius: number): void {
    if (!this.colors) return;
    const isCollapsed = this.collapsedNodes.has(node.id);
    const indicatorSize = 5;
    const indicatorY = -radius - 6;

    // Cercle fond
    sprite.circle(0, indicatorY, indicatorSize);
    sprite.fill(hexToPixiColor(this.colors.bgSurface));
    sprite.circle(0, indicatorY, indicatorSize);
    sprite.stroke({
      width: 1,
      color: hexToPixiColor(this.colors.textMuted),
    });

    // Ligne horizontale (-)
    sprite.moveTo(-indicatorSize * 0.5, indicatorY);
    sprite.lineTo(indicatorSize * 0.5, indicatorY);
    sprite.stroke({
      width: 1,
      color: hexToPixiColor(this.colors.textMuted),
    });

    // Ligne verticale (+) si collapsed
    if (isCollapsed) {
      sprite.moveTo(0, indicatorY - indicatorSize * 0.5);
      sprite.lineTo(0, indicatorY + indicatorSize * 0.5);
      sprite.stroke({
        width: 1,
        color: hexToPixiColor(this.colors.textMuted),
      });
    }
  }

  /**
   * Redessine tous les sprites nœuds.
   * Appelé quand l'état visuel change (sélection, hover, thème, lentille).
   * PAS appelé à chaque tick (seul le repositionnement x/y est fait au tick).
   *
   * Design D2 : pour des graphes < 5000 nœuds, itérer sur tous reste < 1 ms.
   */
  private redrawAllNodes(): void {
    for (const node of this.nodes) {
      const sprite = this.nodeSprites.get(node.id);
      if (sprite) {
        this.drawNode(sprite, node);
      }
    }
  }

  // ─── API publique : hover / highlight ───────────────────────

  /**
   * Active le mode hover : met en surbrillance les nœuds du set et dim les autres.
   * Appelé par le handler d'interaction (TS-007) quand un nœud est survolé.
   * Le linkSet est conservé pour la couche liens (redrawLinks lit highlightLinks).
   */
  setHighlight(nodeIds: Set<string>, linkSet: Set<ForceGraphLink>): void {
    if (this._destroyed || !this._ready) return;
    this.highlightNodes = nodeIds;
    this.highlightLinks = linkSet;
    this.isHoverActive = nodeIds.size > 0;
    this.redrawAllNodes();
    // Les liens doivent aussi refléter le dimming immédiatement (sinon ils restent
    // normaux jusqu'au prochain tick de simulation, qui peut ne jamais venir si
    // la simulation est stabilisée).
    this.redrawLinks();
    // Les labels doivent s'atténuer également pour cohérence visuelle.
    this.updateLabelVisibility();
  }

  /**
   * Désactive le mode hover : tous les nœuds reviennent à opacité normale.
   */
  clearHighlight(): void {
    if (this._destroyed || !this._ready) return;
    this.highlightNodes.clear();
    this.highlightLinks.clear();
    this.isHoverActive = false;
    this.redrawAllNodes();
    this.redrawLinks();
    this.updateLabelVisibility();
  }

  // ─── Rendu liens PIXI (TS-004 CA1-CA7) ──────────────────

  /** Redessine tous les liens avec styles complets (CA1-CA7). */
  private redrawLinks(): void {
    if (!this.linksLayer || !this.colors) return;

    this.linksLayer.clear();

    // Construire les options de rendu (même structure que renderLinks() Canvas 2D)
    const linkOptions: LinkRenderOptions = {
      colors: this.colors,
      highlightLinks: this.highlightLinks,
      isHoverActive: this.isHoverActive,
      pulsingLinks: this.pulsingLinks,
      bisociationPulseTimestamp: Date.now(),
    };

    // E1 fix: itérer sur TOUS les tableaux de liens (normaux + overlays)
    const allLinks: ForceGraphLink[] = [
      ...this.links,
      ...this.bisociationLinks,
      ...this.duplicateLinks,
      ...this.inferredLinks,
    ];

    for (const link of allLinks) {
      // Résoudre source/target (d3-force remplace string par objet)
      const sourceNode = this.nodeMap.get(
        typeof link.source === 'string' ? link.source : (link.source as ForceGraphNode).id
      );
      const targetNode = this.nodeMap.get(
        typeof link.target === 'string' ? link.target : (link.target as ForceGraphNode).id
      );
      if (!sourceNode || !targetNode) continue;

      const sx = sourceNode.x ?? 0;
      const sy = sourceNode.y ?? 0;
      const tx = targetNode.x ?? 0;
      const ty = targetNode.y ?? 0;

      // Obtenir les styles via les fonctions pures existantes
      const cssColor = getLinkColor(link, linkOptions);
      const width = getLinkWidth(link);
      const dashPattern = getLinkDash(link);
      const arrowLen = getArrowLength(link);

      // Convertir la couleur CSS en format PIXI
      const { color: pixiColor, alpha } = cssColorToPixi(cssColor);

      if (dashPattern) {
        // Lien pointillé (CA4)
        this.drawDashedLine(sx, sy, tx, ty, dashPattern, pixiColor, alpha, width);
      } else {
        // Lien plein
        this.linksLayer.moveTo(sx, sy);
        this.linksLayer.lineTo(tx, ty);
        this.linksLayer.stroke({ color: pixiColor, alpha, width });
      }

      // Flèche directionnelle (CA5)
      if (arrowLen > 0) {
        this.drawArrow(sx, sy, tx, ty, arrowLen, pixiColor, alpha);
      }
    }

    // IMP-018 : positionner les labels statiques des arêtes inférées
    this.updateInferredLinkLabelPositions();
  }

  /**
   * Met à jour la position et la visibilité des labels d'arêtes inférées.
   * Positionné au milieu de l'arête avec un offset perpendiculaire.
   * @see IMP-018
   */
  private updateInferredLinkLabelPositions(): void {
    if (!this.viewport) return;

    const scale = this.viewport.scale.x;
    const baseAlpha = computeLabelAlpha(scale, LABEL_FADE_MIN, LABEL_FADE_MAX);

    for (const link of this.inferredLinks) {
      const key = `${link.source}->${link.target}`;
      const label = this.inferredLinkLabels.get(key);
      if (!label) continue;

      const sourceNode = this.nodeMap.get(
        typeof link.source === 'string' ? link.source : (link.source as ForceGraphNode).id
      );
      const targetNode = this.nodeMap.get(
        typeof link.target === 'string' ? link.target : (link.target as ForceGraphNode).id
      );
      if (!sourceNode || !targetNode) {
        label.visible = false;
        continue;
      }

      const sx = sourceNode.x ?? 0;
      const sy = sourceNode.y ?? 0;
      const tx = targetNode.x ?? 0;
      const ty = targetNode.y ?? 0;

      // Milieu de l'arête
      const mx = (sx + tx) / 2;
      const my = (sy + ty) / 2;

      // Offset perpendiculaire pour éviter la superposition avec le trait
      const dx = tx - sx;
      const dy = ty - sy;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len > 0) {
        const nx = -dy / len;
        const ny = dx / len;
        label.x = mx + nx * EDGE_LABEL_OFFSET;
        label.y = my + ny * EDGE_LABEL_OFFSET;
      } else {
        label.x = mx;
        label.y = my;
      }

      // Visibilité liée au zoom (même seuils que les labels nœuds)
      label.alpha = baseAlpha;
      label.visible = baseAlpha > 0;
    }
  }

  /**
   * Dessine une ligne pointillée dans le PIXI.Graphics linksLayer.
   * PIXI.js v8 ne supporte pas nativement setLineDash — simulation par segments.
   * Pattern validé dans usePixiLinksLayer du workbench (US-013 EPIC-045).
   *
   * @param dashPattern - ex: [6, 3] = 6px trait, 3px espace
   */
  private drawDashedLine(
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    dashPattern: number[],
    pixiColor: number,
    alpha: number,
    width: number
  ): void {
    if (!this.linksLayer) return;

    const dx = tx - sx;
    const dy = ty - sy;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) return;

    const nx = dx / len;
    const ny = dy / len;
    let drawn = 0;
    let segIdx = 0;

    while (drawn < len) {
      const segLen = dashPattern[segIdx % dashPattern.length];
      const actualLen = Math.min(segLen, len - drawn);
      const isStroke = segIdx % 2 === 0; // pair = trait, impair = espace

      if (isStroke) {
        this.linksLayer
          .moveTo(sx + nx * drawn, sy + ny * drawn)
          .lineTo(sx + nx * (drawn + actualLen), sy + ny * (drawn + actualLen))
          .stroke({ color: pixiColor, alpha, width });
      }

      drawn += actualLen;
      segIdx++;
    }
  }

  /**
   * Dessine une flèche directionnelle (triangle rempli) à l'extrémité d'un lien.
   * Port de GraphEngine.drawArrow() vers PIXI.Graphics.
   * @see CA5
   */
  private drawArrow(
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    arrowLen: number,
    pixiColor: number,
    alpha: number
  ): void {
    if (!this.linksLayer) return;

    const angle = Math.atan2(ty - sy, tx - sx);
    const nodeRadius = getNodeRadius(this.nodeSizeMultiplier);

    // Pointe de la flèche = bord du nœud cible
    const arrowTipX = tx - Math.cos(angle) * nodeRadius;
    const arrowTipY = ty - Math.sin(angle) * nodeRadius;

    // Base de la flèche (deux points du triangle)
    const baseX1 = arrowTipX - arrowLen * Math.cos(angle - Math.PI / 6);
    const baseY1 = arrowTipY - arrowLen * Math.sin(angle - Math.PI / 6);
    const baseX2 = arrowTipX - arrowLen * Math.cos(angle + Math.PI / 6);
    const baseY2 = arrowTipY - arrowLen * Math.sin(angle + Math.PI / 6);

    this.linksLayer.poly(
      [
        { x: arrowTipX, y: arrowTipY },
        { x: baseX1, y: baseY1 },
        { x: baseX2, y: baseY2 },
      ],
      true
    );
    this.linksLayer.fill({ color: pixiColor, alpha });
  }

  // ─── Conversion types ─────────────────────────────────────

  private toForceNode(node: GraphNode | ForceGraphNode): ForceGraphNode {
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

  private toForceLink(edge: GraphEdge | ArgumentativeForceLink): ForceGraphLink {
    const base: ForceGraphLink = {
      source: edge.source,
      target: edge.target,
      edgeType: edge.edgeType,
      category: edge.category,
    };
    if (edge.edgeType === 'wikilink') {
      base.relationType = edge.relationType;
      base.maturity = edge.maturity;
      base.label = edge.label;
    }
    if (edge.edgeType === 'concept_relation') {
      base.conceptRelationType = edge.relationType;
    }
    if (edge.edgeType === 'bisociation') {
      base.rationale = edge.rationale;
      base.bisociationConfidence = edge.confidence;
      base.bisociationStatus = edge.status;
      base.bisociationId = edge.bisociationId;
    }
    return base;
  }

  private toBisociationForceLink(edge: BisociationEdge): BisociationForceLink {
    return {
      source: edge.source,
      target: edge.target,
      edgeType: 'bisociation',
      rationale: edge.rationale,
      bisociationConfidence: edge.confidence,
      bisociationStatus: edge.status,
      bisociationId: edge.bisociationId,
    };
  }

  // ─── Interactions PIXI (TS-007) ───────────────────────────

  /**
   * Pré-calcule la map de voisins et la map liens-par-nœud à partir des liens courants.
   * O(E) — appelé une seule fois à chaque changement de topologie.
   * Port de GraphInteractionHandler.buildNeighborMap().
   *
   * @see TS-007 CA1
   */
  private buildNeighborMap(): void {
    this.neighborMap.clear();
    this.linksByNode.clear();

    // Itérer sur TOUS les liens affichés (pas seulement links sémantiques).
    // Sans ça, la lentille Concepts (M1) n'a aucun voisin détecté car ses arêtes
    // sont des inferredLinks et non des links standards.
    const allLinks: ForceGraphLink[] = [
      ...this.links,
      ...this.inferredLinks,
      ...this.bisociationLinks,
      ...this.duplicateLinks,
    ];

    for (const link of allLinks) {
      const src =
        typeof link.source === 'object' ? (link.source as { id: string }).id : link.source;
      const tgt =
        typeof link.target === 'object' ? (link.target as { id: string }).id : link.target;

      let srcNeighbors = this.neighborMap.get(src);
      if (!srcNeighbors) {
        srcNeighbors = new Set();
        this.neighborMap.set(src, srcNeighbors);
      }
      let tgtNeighbors = this.neighborMap.get(tgt);
      if (!tgtNeighbors) {
        tgtNeighbors = new Set();
        this.neighborMap.set(tgt, tgtNeighbors);
      }
      srcNeighbors.add(tgt);
      tgtNeighbors.add(src);

      let srcLinks = this.linksByNode.get(src);
      if (!srcLinks) {
        srcLinks = new Set();
        this.linksByNode.set(src, srcLinks);
      }
      let tgtLinks = this.linksByNode.get(tgt);
      if (!tgtLinks) {
        tgtLinks = new Set();
        this.linksByNode.set(tgt, tgtLinks);
      }
      srcLinks.add(link);
      tgtLinks.add(link);
    }
  }

  /**
   * Active l'effet projecteur pour le nœud survolé.
   * Calcule les voisins + liens adjacents, puis délègue à setHighlight().
   * @see TS-007 CA1
   */
  private applyHighlightForNode(nodeId: string): void {
    const neighbors = this.neighborMap.get(nodeId) ?? new Set<string>();
    const highlightNodeIds = new Set<string>([nodeId, ...neighbors]);
    // Copier le Set de liens : `setHighlight` stocke la référence et `clearHighlight`
    // fait `.clear()` dessus, ce qui viderait `linksByNode` (aliasing).
    const adjacentLinks = this.linksByNode.get(nodeId);
    const highlightLinkSet = adjacentLinks
      ? new Set<ForceGraphLink>(adjacentLinks)
      : new Set<ForceGraphLink>();
    this.setHighlight(highlightNodeIds, highlightLinkSet);
  }

  /**
   * Attache les listeners hover (pointerover/pointerout) sur chaque sprite nœud.
   * Gestion transition A->B : pointerover B peut arriver AVANT pointerout A.
   * Le handler pointerout vérifie si hoveredNodeId a déjà changé (skip reset).
   *
   * @see usePixiHoverProjecteur — référence workbench
   * @see TS-007 CA1, CA9, CA10
   */
  private attachHoverListeners(): void {
    for (const [nodeId, sprite] of this.nodeSprites) {
      // Détacher les anciens listeners (idempotent)
      sprite.removeAllListeners('pointerover');
      sprite.removeAllListeners('pointerout');

      sprite.on('pointerover', () => {
        this.hoveredNodeId = nodeId;
        this.applyHighlightForNode(nodeId);

        // Tooltip au hover (inclut les concepts liés en lentille Notes — Option D)
        const node = this.nodeMap.get(nodeId);
        if (node) {
          this.updateTooltip(node);
        }
      });

      sprite.on('pointerout', () => {
        // Transition A->B : si un autre nœud est déjà survolé, ne pas reset
        if (this.hoveredNodeId !== nodeId) return;
        this.hoveredNodeId = null;
        this.clearHighlight();
        this.hideTooltip();
      });
    }
  }

  /**
   * Attache les listeners drag (pointerdown) sur chaque sprite nœud.
   * Les listeners pointermove/pointerup viewport sont attachés une seule fois
   * dans attachViewportListeners() (REVIEW WARN C6-2).
   *
   * @see usePixiDragNode — référence workbench
   * @see TS-007 CA2, CA3, CA4
   */
  private attachDragListeners(): void {
    for (const [nodeId, sprite] of this.nodeSprites) {
      // Détacher les anciens pointerdown
      sprite.removeAllListeners('pointerdown');

      sprite.on('pointerdown', (event: { global: { x: number; y: number } }) => {
        this.dragNodeId = nodeId;
        this.dragStartScreenX = event.global.x;
        this.dragStartScreenY = event.global.y;
        this.isDragging = false;
        this._dragJustEnded = false; // Reset on new pointerdown (KO C6-1)
      });
    }
  }

  /**
   * Attache les listeners pointermove/pointerup sur le viewport une seule fois.
   * Gère le drag nœud, le hover arête, et le click arête dans un handler unifié.
   * Appelé depuis init() — pas depuis syncNodeSprites() (REVIEW WARN C6-2).
   *
   * @see REVIEW KO C6-1 — handler unifié au lieu de removeAllListeners
   * @see TS-007 CA2, CA3, CA8
   */
  private attachViewportListeners(): void {
    if (!this.viewport || this._viewportListenersAttached) return;
    this._viewportListenersAttached = true;

    // --- Unified pointermove handler ---
    this._viewportMoveHandler = (event: { global: { x: number; y: number } }) => {
      // Drag nœud en cours
      if (this.dragNodeId) {
        const dx = event.global.x - this.dragStartScreenX;
        const dy = event.global.y - this.dragStartScreenY;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // CA4 : seuil avant activation du drag
        if (!this.isDragging && distance < DRAG_THRESHOLD_PX) return;

        if (!this.isDragging) {
          // Première activation du drag
          this.isDragging = true;
          // CA2 : désactiver le pan du viewport
          this.viewport?.plugins.pause('drag');
          // Reheat simulation
          this.simulation?.alphaTarget(DRAG_ALPHA_TARGET).restart();
          // Masquer le tooltip
          this.hideTooltip();
        }

        // Convertir en coordonnées monde et fixer le nœud
        if (!this.viewport) return;
        const worldPos = this.viewport.toWorld(event.global.x, event.global.y);
        const node = this.nodeMap.get(this.dragNodeId);
        if (node) {
          node.fx = worldPos.x;
          node.fy = worldPos.y;
        }
        return;
      }

      // T7 : hover arête argumentative (pas de drag actif, pas de nœud survolé)
      if (this.hoveredNodeId === null && this.viewport) {
        const worldPos = this.viewport.toWorld(event.global.x, event.global.y);
        const zoom = this.viewport.scale.x;
        const hit = this.findEdgeAt(worldPos.x, worldPos.y, zoom);
        if (hit && hit.kind === 'argumentative') {
          const screenPos = this.viewport.toScreen(worldPos.x, worldPos.y);
          this.updateArgumentativeLinkTooltip(hit.link, screenPos.x, screenPos.y);
          return;
        }
        // IMP-018 : tooltip pour les arêtes inférées
        if (hit && hit.kind === 'inferred') {
          const screenPos = this.viewport.toScreen(worldPos.x, worldPos.y);
          this.updateInferredLinkTooltip(hit.link, screenPos.x, screenPos.y);
          return;
        }
        this.hideTooltip();
      }
    };

    // --- Unified pointerup handler (T2 drag release + T4 edge click) ---
    this._viewportUpHandler = (event: { global: { x: number; y: number } }) => {
      if (!this.dragNodeId) {
        // No drag was active — check for edge click (T4)
        // But skip if a drag just ended (KO C6-1: _dragJustEnded flag)
        if (this._dragJustEnded) {
          this._dragJustEnded = false;
          return;
        }

        // T4 CA8 : edge click on viewport background
        if (this.viewport) {
          const worldPos = this.viewport.toWorld(event.global.x, event.global.y);
          const zoom = this.viewport.scale.x;
          const hit = this.findEdgeAt(worldPos.x, worldPos.y, zoom);
          if (hit) {
            const screenPos = this.viewport.toScreen(worldPos.x, worldPos.y);
            if (hit.kind === 'argumentative' && this.onArgumentativeLinkClick) {
              this.onArgumentativeLinkClick(hit.link, screenPos.x, screenPos.y);
            } else if (hit.kind === 'duplicate' && this.onDuplicateLinkClick) {
              this.onDuplicateLinkClick(hit.link, screenPos.x, screenPos.y);
            } else if (hit.kind === 'inferred' && this.onInferredLinkClick) {
              this.onInferredLinkClick(hit.link, screenPos.x, screenPos.y);
            }
          }
        }
        return;
      }

      if (this.isDragging) {
        const node = this.nodeMap.get(this.dragNodeId);
        if (node) {
          // CA3 : libérer fx/fy (undefined = non fixé pour d3-force)
          node.fx = undefined;
          node.fy = undefined;
        }
        // Laisser la simulation converger
        this.simulation?.alphaTarget(0);
        // CA3 : réactiver le pan du viewport
        this.viewport?.plugins.resume('drag');
        // KO C6-1 : flag pour empêcher faux clic arête
        this._dragJustEnded = true;
      }

      this.dragNodeId = null;
      this.isDragging = false;
    };

    this.viewport.on('pointermove', this._viewportMoveHandler);
    this.viewport.on('pointerup', this._viewportUpHandler);
    this.viewport.on('pointerupoutside', this._viewportUpHandler);
  }

  /**
   * Attache les listeners click (pointerup) sur chaque sprite nœud.
   * Un clic est détecté quand le déplacement pointerdown→pointerup est < DRAG_THRESHOLD_PX.
   * Inclut le fallback edge click sur le viewport.
   *
   * @see usePixiClickNode — référence workbench
   * @see TS-007 CA4, CA5, CA8
   */
  private attachClickListeners(): void {
    for (const [nodeId, sprite] of this.nodeSprites) {
      sprite.removeAllListeners('pointerup');

      sprite.on('pointerup', (event: { global: { x: number; y: number } }) => {
        if (this.dragNodeId !== nodeId) return;

        // Si un drag actif a eu lieu, ne pas traiter comme clic
        if (this.isDragging) return;

        const dx = event.global.x - this.dragStartScreenX;
        const dy = event.global.y - this.dragStartScreenY;
        const distance = Math.sqrt(dx * dx + dy * dy);

        // CA4 : seuil partagé avec drag
        if (distance >= DRAG_THRESHOLD_PX) return;

        // CA5 : click nœud → callback
        const node = this.nodeMap.get(nodeId);
        if (node) {
          this.onNodeClick?.(node);
        }
      });
    }
  }

  // ─── Hit-testing arêtes (TS-007 T4) ─────────────────────

  /**
   * Calcule la distance au carré entre le point (px, py) et le segment (ax, ay)->(bx, by).
   * Algorithme standard O(1). Port identique de GraphInteractionHandler.
   */
  private pointToSegmentDistanceSq(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const closestX = ax + t * dx;
    const closestY = ay + t * dy;
    return (px - closestX) ** 2 + (py - closestY) ** 2;
  }

  /**
   * Détecte si le curseur (en coordonnées monde) survole une arête.
   * Cherche dans les arêtes argumentatives, duplicate et inférées.
   * Retourne le lien trouvé avec son type discriminé, ou null.
   *
   * @param worldX - Coordonnée X en espace monde (graphe)
   * @param worldY - Coordonnée Y en espace monde (graphe)
   * @param zoom - Facteur de zoom courant (pour ajuster le seuil)
   * @see TS-007 CA8
   */
  private findEdgeAt(
    worldX: number,
    worldY: number,
    zoom: number
  ):
    | { link: ArgumentativeForceLink; kind: 'argumentative' }
    | { link: ForceGraphLink; kind: 'duplicate' | 'inferred' }
    | null {
    const threshold = LINK_HIT_THRESHOLD_PX / zoom;
    const thresholdSq = threshold * threshold;

    // Helper to test a single link
    const testLink = (link: ForceGraphLink | ArgumentativeForceLink): boolean => {
      const srcId =
        typeof link.source === 'object' ? (link.source as ForceGraphNode).id : link.source;
      const tgtId =
        typeof link.target === 'object' ? (link.target as ForceGraphNode).id : link.target;
      const srcNode = this.nodeMap.get(srcId);
      const tgtNode = this.nodeMap.get(tgtId);
      if (
        srcNode?.x === undefined ||
        srcNode?.y === undefined ||
        tgtNode?.x === undefined ||
        tgtNode?.y === undefined
      )
        return false;
      const distSq = this.pointToSegmentDistanceSq(
        worldX,
        worldY,
        srcNode.x,
        srcNode.y,
        tgtNode.x,
        tgtNode.y
      );
      return distSq <= thresholdSq;
    };

    for (const link of this.argumentativeLinks) {
      if (testLink(link)) return { link, kind: 'argumentative' };
    }
    for (const link of this.duplicateLinks) {
      if (testLink(link)) return { link, kind: 'duplicate' };
    }
    for (const link of this.inferredLinks) {
      if (testLink(link)) return { link, kind: 'inferred' };
    }

    return null;
  }

  // ─── Tooltip DOM (TS-007 T6) ────────────────────────────

  private createTooltip(): HTMLElement {
    const el = document.createElement('div');
    // Position / couche / pointer-events : règle CSS `.relinkia-graph-tooltip` (TS-001 EPIC-OBS-006)
    el.className = 'relinkia-graph-tooltip';
    el.hide();
    return el;
  }

  /**
   * Met à jour le tooltip pour le nœud survolé.
   * Positionné via graphToScreen() (viewport.toScreen).
   * @see TS-007 CA10
   */
  private updateTooltip(node: ForceGraphNode): void {
    if (!this.tooltipEl) return;

    this.tooltipEl.empty();
    if (node.type === 'note') {
      this.renderNoteTooltip(node);
    } else {
      this.renderConceptTooltip(node);
    }
    this.tooltipEl.show();

    // Position en coordonnées écran via graphToScreen()
    const screenPos = this.graphToScreen(node.x ?? 0, node.y ?? 0);
    this.positionTooltip(screenPos.x, screenPos.y);
  }

  private renderNoteTooltip(node: ForceGraphNode): void {
    if (!this.tooltipEl) return;
    const title = this.truncateLabel(node.label);
    const connections = node.connectionCount;

    const titleEl = document.createElement('div');
    titleEl.className = 'relinkia-tooltip-title';
    titleEl.textContent = title;

    const infoEl = document.createElement('div');
    infoEl.className = 'relinkia-tooltip-info';
    infoEl.textContent = t('graph.tooltip.connections', { count: connections });

    this.tooltipEl.appendChild(titleEl);
    this.tooltipEl.appendChild(infoEl);

    // Concepts détectés (lentille Notes uniquement) — rendus en chips wrappées.
    // Remplace l'ancien NoteConceptsPopover séparé (Option D).
    if (this.currentLens === 'notes') {
      const conceptLabels = this.getConceptLabelsForNote(node.id);
      if (conceptLabels.length > 0) {
        const headerEl = document.createElement('div');
        headerEl.className = 'relinkia-tooltip-concepts-header';
        headerEl.textContent = t('graph.tooltip.relatedConcepts');
        this.tooltipEl.appendChild(headerEl);

        const chipsEl = document.createElement('div');
        chipsEl.className = 'relinkia-tooltip-concepts';

        const MAX_CONCEPTS = 5;
        const displayed = conceptLabels.slice(0, MAX_CONCEPTS);
        const overflow = conceptLabels.length - MAX_CONCEPTS;

        for (const label of displayed) {
          const chip = document.createElement('span');
          chip.className = 'relinkia-tooltip-concept-chip';
          chip.textContent = label;
          chipsEl.appendChild(chip);
        }

        if (overflow > 0) {
          const overflowChip = document.createElement('span');
          overflowChip.className =
            'relinkia-tooltip-concept-chip relinkia-tooltip-concept-chip--overflow';
          overflowChip.textContent = `+${overflow}`;
          chipsEl.appendChild(overflowChip);
        }

        this.tooltipEl.appendChild(chipsEl);
      }
    }
  }

  /**
   * Extrait les labels des concepts associés à une note via les arêtes `concept_mention`.
   * Adapté de GraphInteractionHandler — accès direct this.links / this.nodeMap (REVIEW WARN C6-4).
   * @see US-008 EPIC-OBS-009
   */
  private getConceptLabelsForNote(noteId: string): string[] {
    const labels: string[] = [];
    for (const link of this.links) {
      if (link.edgeType !== 'concept_mention') continue;
      const srcId =
        typeof link.source === 'object' ? (link.source as ForceGraphNode).id : link.source;
      if (srcId !== noteId) continue;
      const tgtId =
        typeof link.target === 'object' ? (link.target as ForceGraphNode).id : link.target;
      const conceptNode = this.nodeMap.get(tgtId);
      if (conceptNode?.label) {
        labels.push(conceptNode.label);
      }
    }
    return labels;
  }

  private renderConceptTooltip(node: ForceGraphNode): void {
    if (!this.tooltipEl) return;
    const name = this.truncateLabel(node.label);
    const mentions = node.mentionCount ?? 0;
    const confidence = Math.round((node.confidence ?? 1) * 100);

    const titleEl = document.createElement('div');
    titleEl.className = 'relinkia-tooltip-title';
    titleEl.textContent = name;

    const infoEl = document.createElement('div');
    infoEl.className = 'relinkia-tooltip-info';
    infoEl.textContent = t('graph.tooltip.mentions', { count: mentions, confidence });

    this.tooltipEl.appendChild(titleEl);
    this.tooltipEl.appendChild(infoEl);
  }

  /**
   * Affiche un tooltip enrichi pour une arête argumentative survolée.
   * Port de GraphInteractionHandler.updateArgumentativeLinkTooltip().
   * @see TS-007 T7
   */
  private updateArgumentativeLinkTooltip(
    link: ArgumentativeForceLink,
    canvasX: number,
    canvasY: number
  ): void {
    if (!this.tooltipEl) return;

    this.tooltipEl.empty();

    const role = link.argumentRole;
    const roleLabel = getArgumentativeRoleLabel(role, this.useToulminTerminology);
    const roleDescription = getArgumentativeRoleDescription(role);
    const confidence = Math.round(link.confidence * 100);
    const source =
      link.createdBy === 'user'
        ? t('graph.argument.validatedByYou')
        : t('graph.argument.aiConfidence', { confidence });

    const titleEl = document.createElement('div');
    titleEl.className = 'relinkia-tooltip-title';
    titleEl.textContent = roleLabel;

    const descEl = document.createElement('div');
    descEl.className = 'relinkia-tooltip-info';
    descEl.textContent = roleDescription;

    const sourceEl = document.createElement('div');
    sourceEl.className = 'relinkia-tooltip-info';
    sourceEl.textContent = source;

    this.tooltipEl.appendChild(titleEl);
    this.tooltipEl.appendChild(descEl);
    if (link.context) {
      const contextEl = document.createElement('div');
      contextEl.className = 'relinkia-tooltip-context';
      contextEl.textContent = t('common.quote', {
        text: `${link.context.slice(0, 120)}${link.context.length > 120 ? '\u2026' : ''}`,
      });
      this.tooltipEl.appendChild(contextEl);
    }
    this.tooltipEl.appendChild(sourceEl);

    this.tooltipEl.show();
    this.positionTooltip(canvasX, canvasY);
  }

  /**
   * Affiche un tooltip pour une arête inférée entre concepts survolée.
   * Affiche le type de relation dans la langue de l'interface (TS-006 EPIC-OBS-006).
   * @see IMP-018
   */
  private updateInferredLinkTooltip(link: ForceGraphLink, canvasX: number, canvasY: number): void {
    if (!this.tooltipEl) return;

    this.tooltipEl.empty();

    const crt = link.conceptRelationType;
    const typeLabel = crt ? conceptRelationTypeLabel(crt) : t('graph.relation.inferred');

    const titleEl = document.createElement('div');
    titleEl.className = 'relinkia-tooltip-title';
    titleEl.textContent = typeLabel;

    this.tooltipEl.appendChild(titleEl);

    this.tooltipEl.show();
    this.positionTooltip(canvasX, canvasY);
  }

  private positionTooltip(canvasX: number, canvasY: number): void {
    if (!this.tooltipEl) return;

    const containerRect = this.container.getBoundingClientRect();
    const containerW = containerRect.width;
    const containerH = containerRect.height;

    const tooltipW = this.tooltipEl.offsetWidth;
    const tooltipH = this.tooltipEl.offsetHeight;

    let left = canvasX + TOOLTIP_OFFSET_X;
    let top = canvasY + TOOLTIP_OFFSET_Y - tooltipH;

    if (left + tooltipW > containerW) {
      left = canvasX - TOOLTIP_OFFSET_X - tooltipW;
    }
    if (top < 0) {
      top = canvasY + TOOLTIP_OFFSET_X;
    }
    if (top + tooltipH > containerH) {
      top = containerH - tooltipH;
    }
    if (left < 0) {
      left = 0;
    }

    this.tooltipEl.setCssProps({
      '--rlk-tooltip-left': `${left}px`,
      '--rlk-tooltip-top': `${top}px`,
    });
  }

  private hideTooltip(): void {
    if (this.tooltipEl) {
      this.tooltipEl.hide();
    }
  }

  private truncateLabel(label: string): string {
    if (label.length <= TOOLTIP_MAX_LABEL_LENGTH) return label;
    return label.slice(0, TOOLTIP_MAX_LABEL_LENGTH - 1) + '\u2026';
  }

  // ─── Queue interne (ADR-036) ──────────────────────────────

  private flushPendingCalls(): void {
    const calls = this._pendingCalls;
    this._pendingCalls = [];
    for (const call of calls) {
      if (this._destroyed) break;
      call();
    }
  }

  // ─── Destroy (CA6) ────────────────────────────────────────

  /**
   * Arrête le moteur et libère toutes les ressources.
   * Idempotent — safe d'appeler plusieurs fois.
   */
  destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;
    this._ready = false;
    this._pendingCalls = [];

    // BUG-011 : annuler le timer framework cool/zoom en cours
    if (this._frameworkCoolTimeout !== null) {
      clearTimeout(this._frameworkCoolTimeout);
      this._frameworkCoolTimeout = null;
    }

    // TS6133 — stub fields consumed by TS-006→TS-008 rendering code
    void [
      this.rawDuplicateEdges,
      this.conceptLensData,
      this._isConceptLensActive,
      this.pulsingLinks,
    ];

    // TS-007 T6 : détruire le tooltip DOM
    this.tooltipEl?.remove();
    this.tooltipEl = null;

    // TS-007 WARN C2-1 : guard resume('drag') avant destruction
    if (this.isDragging && this.viewport) {
      this.viewport.plugins.resume('drag');
    }

    // TS-007 T8 : retirer les listeners viewport ciblés (KO C6-1: .off() au lieu de removeAllListeners)
    if (this.viewport) {
      if (this._viewportMoveHandler) {
        this.viewport.off('pointermove', this._viewportMoveHandler);
      }
      if (this._viewportUpHandler) {
        this.viewport.off('pointerup', this._viewportUpHandler);
        this.viewport.off('pointerupoutside', this._viewportUpHandler);
      }
    }
    this._viewportMoveHandler = null;
    this._viewportUpHandler = null;
    this._viewportListenersAttached = false;

    // TS-007 T8 : libérer les flags drag
    this.isDragging = false;
    this.dragNodeId = null;
    this._dragJustEnded = false;

    // TS-007 T8 : nettoyer les maps d'interaction
    this.neighborMap.clear();
    this.linksByNode.clear();

    // Stop d3-force
    if (this.simulation) {
      this.simulation.stop();
      this.simulation = null;
    }

    // Détruire sprites et labels
    for (const [, sprite] of this.nodeSprites) sprite.destroy();
    this.nodeSprites.clear();
    for (const [, label] of this.nodeLabels) label.destroy();
    this.nodeLabels.clear();

    // Désinstaller la BitmapFont (libérer texture GPU — TS-006 T6)
    BitmapFont.uninstall(BITMAP_FONT_NAME);

    // Nettoyer le listener viewport zoom (TS-006 T5)
    if (this.viewport) {
      this.viewport.off('zoomed');
    }

    // Déconnecter observer
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    // Destroy PIXI
    if (this.app) {
      const canvas = this.app.canvas;
      this.app.destroy(true, { children: true, texture: true });
      if (canvas.parentNode === this.container) {
        this.container.removeChild(canvas);
      }
      this.app = null;
    }

    this.viewport = null;
    this.linksLayer = null;
    this.nodesLayer = null;
    this.labelsLayer = null;

    // Clear data
    this.nodes = [];
    this.links = [];
    this.nodeMap.clear();
    this.bisociationLinks = [];
    this.duplicateLinks = [];
    this.rawDuplicateEdges = [];
    this.inferredLinks = [];
    this.argumentativeLinks = [];
    this.clusterBadges.clear();
    // IMP-018 : nettoyer les labels d'arêtes inférées
    for (const [, label] of this.inferredLinkLabels) {
      label.destroy();
    }
    this.inferredLinkLabels.clear();
    this.conceptLensData = null;
    this._notesPoolNodes = null;
    this._notesPoolLinks = null;

    // Clear callbacks
    this.onNodeClick = null;
    this.onArgumentativeLinkClick = null;
    this.onDuplicateLinkClick = null;
    this.onInferredLinkClick = null;
  }
}
