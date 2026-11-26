// Source: libs/graph/ui/src/renderers/nodeRenderers.ts
// Derniere synchronisation: 2026-03-07
// Adaptations: imports locaux, pas de displayMode

import {
  ORGANIC_NOTE_COLORS,
  ORGANIC_CONCEPT_COLOR,
  ORGANIC_CENTER_HALO_COLOR,
} from '../styles/graph-colors';
import type { ThemeColors } from '../types/graph-types';
import type { ForceGraphNode, NodeRenderOptions } from './renderer-types';
import {
  BASE_NODE_SIZE,
  DIMMING_OPACITY,
  getNodeOpacity,
  getNodeBorderStyle,
  getAnimationProps,
  computeAnimatedOpacity,
  computeValidationScale,
} from './renderer-constants';

/**
 * Ajoute une composante alpha a une couleur hex.
 */
export function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Dessine un chemin de cercle (notes, R1). */
function drawCirclePath(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.beginPath();
  ctx.arc(x, y, size, 0, 2 * Math.PI);
}

/** Dessine un chemin de losange (concepts, R1). */
function drawDiamondPath(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.lineTo(x + size, y);
  ctx.lineTo(x, y + size);
  ctx.lineTo(x - size, y);
  ctx.closePath();
}

/** Dessine le chemin du noeud selon son type (R1). */
function drawNodePath(
  node: ForceGraphNode,
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number
): void {
  if (node.type === 'concept') {
    drawDiamondPath(ctx, x, y, size);
  } else {
    drawCirclePath(ctx, x, y, size);
  }
}

/** Calcule le rayon d'un noeud. Taille uniforme (R2). */
export function getNodeRadius(nodeSizeMultiplier: number): number {
  return BASE_NODE_SIZE * nodeSizeMultiplier;
}

/** Retourne la couleur de remplissage d'un noeud en mode organique. */
export function getOrganicNodeColor(node: ForceGraphNode): string {
  if (node.type === 'concept') return ORGANIC_CONCEPT_COLOR;
  return ORGANIC_NOTE_COLORS[node.noteType ?? 'permanent'];
}

/** Retourne la couleur de remplissage d'un noeud en mode detaille. */
export function getDetailedNodeColor(node: ForceGraphNode, colors: ThemeColors): string {
  if (node.type === 'concept') return colors.conceptPrimary;
  return colors.accentPrimary;
}

/**
 * Fonction principale de rendu d'un noeud sur le Canvas.
 */
export function renderNode(
  node: ForceGraphNode,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  options: NodeRenderOptions
): void {
  const {
    colors,
    selectedNodeId,
    centerNodeId,
    highlightNodes,
    isHoverActive,
    nodeSizeMultiplier,
    nodeGroupColors,
    expandableNodes,
    collapsedNodes,
    m3SelectedNodeIds,
  } = options;
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const radius = getNodeRadius(nodeSizeMultiplier);
  const isHighlighted = highlightNodes.has(node.id);
  const isDimmed = isHoverActive && !isHighlighted;
  const isSelected = selectedNodeId === node.id;
  const isCenter = centerNodeId === node.id;
  const isM3Selected = m3SelectedNodeIds?.has(node.id) ?? false;

  // --- R3 : opacite du noeud ---
  const baseOpacity = getNodeOpacity(node);
  const isOrphan = node.connectionCount === 0;
  const opacity = isOrphan ? baseOpacity * 0.6 : baseOpacity;
  const borderStyle = getNodeBorderStyle(node);

  // --- R5 : animations temps reel IA ---
  const animProps = getAnimationProps(node);
  const animatedOpacity = computeAnimatedOpacity(opacity, animProps);
  const validationScale = computeValidationScale(animProps);
  const animatedRadius = radius * validationScale;

  // --- Couleur du noeud ---
  const groupColor = nodeGroupColors.get(node.id);
  const baseColor =
    groupColor ?? (node.type === 'concept' ? colors.accentPrimary : colors.textFaint);

  const fillColor = isDimmed
    ? withAlpha(colors.textFaint, DIMMING_OPACITY)
    : withAlpha(baseColor, animatedOpacity);

  // --- Halo pour le noeud central (mode local) ---
  if (isCenter && !isDimmed) {
    ctx.save();
    drawNodePath(node, ctx, x, y, animatedRadius + 4);
    ctx.fillStyle = ORGANIC_CENTER_HALO_COLOR;
    ctx.fill();
    ctx.restore();
  }

  // --- Forme principale (R1) ---
  drawNodePath(node, ctx, x, y, animatedRadius);
  ctx.fillStyle = fillColor;
  ctx.fill();

  // --- Bordure pointillee pour concepts IA (R3) ---
  if (borderStyle && !isDimmed) {
    ctx.save();
    drawNodePath(node, ctx, x, y, animatedRadius);
    ctx.setLineDash(borderStyle);
    ctx.strokeStyle = withAlpha(baseColor, animatedOpacity * 0.8);
    ctx.lineWidth = 1 / globalScale;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // --- Anneau de selection ---
  if (isSelected) {
    drawNodePath(node, ctx, x, y, animatedRadius + 2);
    ctx.strokeStyle = colors.accentPrimary;
    ctx.lineWidth = 2 / globalScale;
    ctx.stroke();
  }

  // --- Anneau de sélection M3 (multi-sélection) — US-012 EPIC-OBS-009 ---
  if (isM3Selected) {
    drawNodePath(node, ctx, x, y, animatedRadius + 4);
    ctx.strokeStyle = '#F59E0B'; // amber-400
    ctx.lineWidth = 2.5 / globalScale;
    ctx.stroke();
  }

  // --- Label du noeud (visible selon le type et le zoom) ---
  // Notes : seuil 1.5 (comportement natif Obsidian — labels cachés par défaut).
  // Concepts : seuil 0.3 (labels toujours visibles car le nom IS le contenu).
  const labelThreshold = node.type === 'concept' ? 0.3 : 1.5;
  if (globalScale >= labelThreshold || isSelected || isHighlighted) {
    const labelOpacity =
      isSelected || isHighlighted ? 1 : Math.min((globalScale - labelThreshold) / 0.5, 1);
    const fontSize = Math.max(12 / globalScale, 2);
    ctx.font = `${fontSize}px 'Inter', sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = isDimmed
      ? withAlpha(colors.textFaint, DIMMING_OPACITY * labelOpacity)
      : withAlpha(colors.textBody, labelOpacity);
    ctx.fillText(node.label, x, y + animatedRadius + 2);
  }

  // --- Indicateur expand/collapse (mode arbre) ---
  if (expandableNodes.has(node.id)) {
    const isCollapsed = collapsedNodes.has(node.id);
    const indicatorSize = 5 / globalScale;
    const indicatorY = y - animatedRadius - 6 / globalScale;

    ctx.beginPath();
    ctx.arc(x, indicatorY, indicatorSize, 0, 2 * Math.PI);
    ctx.fillStyle = colors.bgSurface;
    ctx.fill();
    ctx.strokeStyle = colors.textMuted;
    ctx.lineWidth = 1 / globalScale;
    ctx.stroke();

    // + ou -
    ctx.beginPath();
    ctx.strokeStyle = colors.textMuted;
    ctx.lineWidth = 1 / globalScale;
    // Ligne horizontale (-)
    ctx.moveTo(x - indicatorSize * 0.5, indicatorY);
    ctx.lineTo(x + indicatorSize * 0.5, indicatorY);
    if (isCollapsed) {
      // Ligne verticale (+)
      ctx.moveTo(x, indicatorY - indicatorSize * 0.5);
      ctx.lineTo(x, indicatorY + indicatorSize * 0.5);
    }
    ctx.stroke();
  }
}

/**
 * Calcule la zone de clic d'un noeud (pour la detection hit).
 */
export function paintNodeArea(
  node: ForceGraphNode,
  color: string,
  ctx: CanvasRenderingContext2D,
  nodeSizeMultiplier: number
): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const radius = getNodeRadius(nodeSizeMultiplier) + 4;
  drawNodePath(node, ctx, x, y, radius);
  ctx.fillStyle = color;
  ctx.fill();
}
