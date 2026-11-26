/**
 * Types et constantes pour les paramètres de force de la simulation graphe.
 * Fichier séparé pour éviter les imports circulaires entre graph-engine.ts et graph-config-panel.ts.
 *
 * @see IMP-012 EPIC-OBS-009
 */

/**
 * Paramètres de force de la simulation physique du graphe.
 */
export interface GraphForceParams {
  /** Force de répulsion entre nœuds (négatif = répulsion). Défaut : -120 */
  chargeStrength: number;
  /** Distance de liaison entre nœuds connectés (px). Défaut : 80 */
  linkDistance: number;
  /** Taux de décroissance de l'alpha (vitesse de stabilisation). Défaut : 0.028 */
  alphaDecay: number;
}

/** Valeurs par défaut alignées sur les constantes de GraphEngine. */
export const DEFAULT_FORCE_PARAMS: Readonly<GraphForceParams> = {
  chargeStrength: -120,
  linkDistance: 80,
  alphaDecay: 0.028,
} as const;

/**
 * Calcule des paramètres de force adaptés à la taille du graphe.
 * Sur les vaults denses (> 200 nœuds), augmente la répulsion et la distance des liens
 * pour aérer visuellement et limiter le clumping au centre.
 *
 * Échelle :
 * - ≤ 100 nœuds : valeurs par défaut (-120 / 80) — graphe peu dense
 * - 100–500 nœuds : interpolation progressive vers -250 / 110
 * - 500–1500 nœuds : interpolation vers -400 / 150
 * - > 1500 nœuds : plafond à -500 / 180
 *
 * `alphaDecay` est légèrement abaissé pour les gros graphes (plus de temps pour
 * se stabiliser proprement avant d'arrêter la simulation).
 */
export function computeAdaptiveForceParams(nodeCount: number): GraphForceParams {
  if (nodeCount <= 100) {
    return { ...DEFAULT_FORCE_PARAMS };
  }

  // Interpolation linéaire entre 2 paliers
  const lerp = (a: number, b: number, t: number): number =>
    a + (b - a) * Math.min(1, Math.max(0, t));

  let chargeStrength: number;
  let linkDistance: number;
  let alphaDecay: number;

  if (nodeCount <= 500) {
    const t = (nodeCount - 100) / 400; // 0 à 1 entre 100 et 500
    chargeStrength = lerp(-120, -250, t);
    linkDistance = lerp(80, 110, t);
    alphaDecay = lerp(0.028, 0.022, t);
  } else if (nodeCount <= 1500) {
    const t = (nodeCount - 500) / 1000; // 0 à 1 entre 500 et 1500
    chargeStrength = lerp(-250, -400, t);
    linkDistance = lerp(110, 150, t);
    alphaDecay = lerp(0.022, 0.018, t);
  } else {
    chargeStrength = -500;
    linkDistance = 180;
    alphaDecay = 0.015;
  }

  return {
    chargeStrength: Math.round(chargeStrength),
    linkDistance: Math.round(linkDistance),
    alphaDecay: Number(alphaDecay.toFixed(4)),
  };
}
