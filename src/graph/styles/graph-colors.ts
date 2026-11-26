// Source: libs/graph/ui/src/hooks/useThemeColors.ts (resolveObsidianColors)
//         libs/graph/ui/src/styles/organic-colors.ts (constantes organiques)
//         SPIKE-029 (mapping CSS variables Obsidian)
// Derniere synchronisation: 2026-03-07
// Adaptations: document.body au lieu de document.documentElement,
//              CSS variables Obsidian au lieu de web,
//              fallbacks dark-theme hard-codes

import type { ThemeColors, GraphNoteType } from '../types/graph-types';

// ─── Theme Colors (CSS variables Obsidian) ───────────────────

/**
 * Lit les CSS variables Obsidian via getComputedStyle(document.body)
 * et retourne un objet ThemeColors compatible avec les renderers Canvas.
 *
 * Chaque couleur a un fallback dark-theme hard-code pour les themes
 * communautaires qui ne definissent pas toutes les variables.
 */
export function resolveObsidianColors(): ThemeColors {
  const style = getComputedStyle(document.body);
  const get = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;

  return {
    bgApp: get('--background-primary', '#1e1e1e'),
    bgSurface: get('--background-secondary', '#262626'),
    bgCard: get('--background-secondary', '#262626'),
    bgElevated: get('--background-secondary-alt', '#333333'),

    textPrimary: get('--text-normal', '#dcddde'),
    textBody: get('--text-normal', '#dcddde'),
    textMuted: get('--text-muted', '#999999'),
    textSubtle: get('--text-muted', '#999999'),
    textFaint: get('--text-faint', '#666666'),

    accentPrimary: get('--interactive-accent', '#7f6df2'),
    accentSecondary: get('--interactive-accent', '#7f6df2'),
    accentLight: get('--text-accent', '#7f6df2'),

    borderDefault: get('--background-modifier-border', '#4a4a4a'),
    borderSubtle: get('--background-modifier-border', '#4a4a4a'),
    borderStrong: get('--background-modifier-border', '#4a4a4a'),

    link: get('--text-accent', '#7f6df2'),

    conceptPrimary: get('--color-purple', '#a882ff'),
    info: get('--color-blue', '#2db9e2'),
    warning: get('--color-yellow', '#e5c07b'),
    error: get('--color-red', '#e06c75'),
    success: get('--color-green', '#98c379'),
  };
}

// ─── Organic Colors (independantes du theme) ─────────────────

/** Couleurs des noeuds en mode organique (tons doux violet/bleu) */
export const ORGANIC_NOTE_COLORS: Record<GraphNoteType, string> = {
  fleeting: '#a78bfa', // violet-400
  literature: '#60a5fa', // blue-400
  permanent: '#8b5cf6', // violet-500
  index: '#94a3b8', // slate-400
  project: '#c084fc', // purple-400
  synthesis: '#22d3ee', // cyan-400
  question: '#f472b6', // pink-400
};

export const ORGANIC_CONCEPT_COLOR = '#38bdf8'; // sky-400

/** Tailles des cercles en mode organique (rayon en px) */
export const ORGANIC_NODE_MIN_RADIUS = 8;
export const ORGANIC_NODE_MAX_RADIUS = 32;
export const ORGANIC_NODE_BASE_RADIUS = 12;

/**
 * Calcule le rayon d'un noeud proportionnel au nombre de connexions.
 */
export function computeOrganicNodeRadius(
  connectionCount: number,
  maxConnectionCount: number
): number {
  if (maxConnectionCount <= 0) return ORGANIC_NODE_BASE_RADIUS;
  const ratio = connectionCount / maxConnectionCount;
  return ORGANIC_NODE_MIN_RADIUS + ratio * (ORGANIC_NODE_MAX_RADIUS - ORGANIC_NODE_MIN_RADIUS);
}

/** Seuil de connexions pour afficher le label en permanence */
export const ORGANIC_LABEL_MIN_CONNECTIONS = 3;

/** Couleur uniforme des aretes en mode organique */
export const ORGANIC_EDGE_COLOR = '#4b5563'; // gray-600
export const ORGANIC_EDGE_HOVER_COLOR = '#9ca3af'; // gray-400
export const ORGANIC_EDGE_STROKE_WIDTH = 1;

/** Halo pour le noeud central */
export const ORGANIC_CENTER_HALO_COLOR = 'rgba(251, 191, 36, 0.3)'; // amber-400 @ 30%
