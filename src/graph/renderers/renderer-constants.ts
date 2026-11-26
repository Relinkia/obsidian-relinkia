// Source: libs/graph/ui/src/renderers/constants.ts
//         libs/graph/ui/src/renderers/animationProps.ts
// Derniere synchronisation: 2026-03-07
// Adaptations: fusion constants + animationProps en un seul fichier

import type { ForceGraphNode } from './renderer-types';

// ─── Constantes de rendu ─────────────────────────────────────

/** Taille de base de tous les noeuds (R2 — pas de sizing variable) */
export const BASE_NODE_SIZE = 4;

/** Opacite des elements dimmes pendant un hover (R8) */
export const DIMMING_OPACITY = 0.15;

// ─── Opacite des noeuds (R3) ────────────────────────────────

/**
 * Calcule l'opacite d'un noeud en fonction de la confiance IA (R3).
 *
 * Notes : toujours opaques (1.0).
 * Concepts : opacite = 0.3 + confidence * 0.7
 */
export function getNodeOpacity(node: ForceGraphNode): number {
  if (node.type === 'note') return 1;
  return 0.3 + (node.confidence ?? 1) * 0.7;
}

/**
 * Retourne le pattern de bordure pointillee pour les concepts IA (R3).
 *
 * Concepts IA non valides (confidence < 1.0) : pointille [2, 2].
 * Sinon : null (pas de bordure speciale).
 */
export function getNodeBorderStyle(node: ForceGraphNode): number[] | null {
  if (node.type === 'note') return null;
  if ((node.confidence ?? 1) >= 1.0) return null;
  return [2, 2];
}

// ─── Animations (R5) ────────────────────────────────────────

/**
 * Proprietes d'animation stockees en runtime sur les noeuds ForceGraphNode.
 */
export interface NodeAnimationProps {
  /** Le noeud est en cours d'apparition */
  _isNew?: boolean;
  /** Progression de l'animation (0 -> 1 pour fade-in, 1 -> 0 pour fade-out) */
  _appearanceProgress?: number;
  /** Intensite du pulse pour les suggestions (0-1 sinusoidal) */
  _pulseIntensity?: number;
  /** Le noeud est candidat a une fusion */
  _isFusionCandidate?: boolean;
  /** Le noeud est en cours de validation */
  _isValidating?: boolean;
  /** Le noeud est en cours de rejet/fade-out */
  _isRejecting?: boolean;
}

/** Lit les props d'animation depuis un ForceGraphNode. */
export function getAnimationProps(node: ForceGraphNode): NodeAnimationProps {
  return {
    _isNew: node['_isNew'] as boolean | undefined,
    _appearanceProgress: node['_appearanceProgress'] as number | undefined,
    _pulseIntensity: node['_pulseIntensity'] as number | undefined,
    _isFusionCandidate: node['_isFusionCandidate'] as boolean | undefined,
    _isValidating: node['_isValidating'] as boolean | undefined,
    _isRejecting: node['_isRejecting'] as boolean | undefined,
  };
}

/**
 * Calcule l'opacite finale d'un noeud en tenant compte des animations R5.
 */
export function computeAnimatedOpacity(baseOpacity: number, animProps: NodeAnimationProps): number {
  const progress = animProps._appearanceProgress ?? 1;

  if (animProps._isNew || animProps._isRejecting) {
    return baseOpacity * progress;
  }

  if (animProps._pulseIntensity !== undefined) {
    const pulseMin = 0.6;
    const pulseRange = 0.4;
    return baseOpacity * (pulseMin + pulseRange * animProps._pulseIntensity);
  }

  return baseOpacity;
}

/**
 * Calcule le scale factor pour l'animation de validation.
 * Effet de "pop" : le noeud grossit legerement puis revient.
 */
export function computeValidationScale(animProps: NodeAnimationProps): number {
  if (!animProps._isValidating) return 1;
  const progress = animProps._appearanceProgress ?? 1;
  if (progress < 0.5) {
    return 1 + 0.6 * progress; // 1 -> 1.3
  }
  return 1.3 - 0.6 * (progress - 0.5); // 1.3 -> 1.0
}
