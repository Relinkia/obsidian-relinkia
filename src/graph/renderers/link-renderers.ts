// Source: libs/graph/ui/src/renderers/linkRenderers.ts
// Derniere synchronisation: 2026-03-07
// Adaptations: imports locaux, source/target toujours string

import { withAlpha } from './node-renderers';
import type { ForceGraphLink, LinkRenderOptions, ArgumentativeForceLink } from './renderer-types';
import type { ThemeColors } from '../types/graph-types';
import { t, type PlainKey } from '../../i18n';

/** Constante pour les tensions — couleur fixe */
const TENSION_COLOR = 'hsla(0, 84%, 60%, 0.6)';

type R4NoteRelationType = 'tension' | 'source' | 'approfondissement';

/** Mappe un type de relation note-note vers les 3 categories R4. */
function mapToR4RelationType(relationType?: string): R4NoteRelationType {
  if (relationType === 'tension') return 'tension';
  if (relationType === 'source') return 'source';
  return 'approfondissement';
}

/** Infere la categorie structurelle a partir de edgeType si category est absent. */
function inferCategory(link: ForceGraphLink): 'note-note' | 'note-concept' | 'concept-concept' {
  if (link.category) return link.category;
  switch (link.edgeType) {
    case 'wikilink':
    case 'semantic_similarity':
    case 'bisociation': // TS-006 EPIC-037
    case 'duplicate': // US-002 EPIC-OBS-009
      return 'note-note';
    case 'concept_mention':
      return 'note-concept';
    case 'concept_relation':
    case 'inferred_relation': // TS-003 EPIC-OBS-009
      return 'concept-concept';
    default:
      return 'note-note';
  }
}

// ─── Bisociation Link Renderers (TS-006 EPIC-037) ─────────────

/**
 * Couleur or fixe pour les arêtes bisociation.
 * @see TS-006 EPIC-037
 */
export const BISOCIATION_GOLD_COLOR = '#F59E0B';

/**
 * Couleur orange fixe pour les arêtes duplicate sémantique.
 * @see US-002 EPIC-OBS-009
 */
export const DUPLICATE_ORANGE_COLOR = '#F97316';

/**
 * Couleur violette pour les arêtes de relations inférées entre concepts.
 * @see TS-003 EPIC-OBS-009
 */
export const INFERRED_RELATION_COLOR = '#A855F7';

// ─── Couleurs par type de relation concept→concept (IMP-018) ──────────
// Source: libs/graph/ui/src/styles/graph-colors.ts — synchro 2026-04-17

/**
 * Couleurs des arêtes inférées par type de relation concept→concept.
 * Alignées avec l'application Web pour cohérence visuelle inter-plateformes.
 * @see IMP-018
 */
export const CONCEPT_RELATION_EDGE_COLORS: Record<string, string> = {
  broader: '#d97706', // amber-600
  narrower: '#f59e0b', // amber-500
  related: '#fbbf24', // amber-400
  opposite: '#dc2626', // red-600
};

/**
 * Libellés des types de relation concept→concept : CLÉS i18n traduites à l'affichage
 * (TS-006 EPIC-OBS-006, glossaire § 5). Aussi dessinés dans le canevas (étiquettes d'arêtes).
 * @see IMP-018
 */
export const CONCEPT_RELATION_TYPE_LABEL_KEYS: Record<string, PlainKey> = {
  broader: 'graph.relation.broader',
  narrower: 'graph.relation.narrower',
  related: 'graph.relation.related',
  opposite: 'graph.relation.opposite',
};

/** Libellé traduit d'un type de relation ; un type inconnu de l'API s'affiche tel quel. */
export function conceptRelationTypeLabel(type: string): string {
  const key = CONCEPT_RELATION_TYPE_LABEL_KEYS[type];
  return key ? t(key) : type;
}

/**
 * Facteur d'animation pulsante pour les arêtes bisociation.
 * Oscillation entre 0.6 et 1.0 sur un cycle de 2 secondes.
 *
 * Formule : 0.6 + 0.4 * (0.5 + 0.5 * sin(2π * t / 2000))
 * = 0.6 + 0.2 * (1 + sin(π * t / 1000))
 *
 * Retourne une valeur dans [0.6, 1.0].
 * Testable car basé sur un timestamp passé en paramètre.
 *
 * @param timestamp - Timestamp en millisecondes (ex: Date.now())
 * @returns Facteur entre 0.6 et 1.0
 * @see TS-006 EPIC-037
 */
export function getBisociationPulseFactor(timestamp: number): number {
  return 0.6 + 0.2 * (1 + Math.sin((Math.PI * timestamp) / 1000));
}

/** Retourne la couleur d'un lien selon sa categorie et son type de relation (R4). */
export function getLinkColor(link: ForceGraphLink, options: LinkRenderOptions): string {
  const { colors, highlightLinks, isHoverActive } = options;
  const isHighlighted = highlightLinks.has(link);
  const isDimmed = isHoverActive && !isHighlighted;

  if (isDimmed) {
    return withAlpha(colors.textFaint, 0.08);
  }

  // US-002 EPIC-OBS-009 — Arêtes duplicate : couleur orange fixe
  if (link.edgeType === 'duplicate') {
    return withAlpha(DUPLICATE_ORANGE_COLOR, 0.85);
  }

  // IMP-018 — Arêtes inférées : couleur par type de relation, fallback violet
  if (link.edgeType === 'inferred_relation') {
    const crt = link.conceptRelationType;
    const typeColor = crt ? CONCEPT_RELATION_EDGE_COLORS[crt] : undefined;
    return withAlpha(typeColor ?? INFERRED_RELATION_COLOR, 0.7);
  }

  // TS-006 EPIC-037 — Arêtes bisociation : couleur or + animation pulsante (avant les autres)
  if (link.edgeType === 'bisociation') {
    const pulseFactor =
      options.bisociationPulseTimestamp !== undefined
        ? getBisociationPulseFactor(options.bisociationPulseTimestamp)
        : 1.0;
    return withAlpha(BISOCIATION_GOLD_COLOR, pulseFactor);
  }

  // R5 — liens pulsants (suggestions IA en attente)
  if (options.pulsingLinks) {
    const key = `${link.source}->${link.target}`;
    if (options.pulsingLinks.has(key)) {
      return withAlpha(colors.accentLight, 0.5);
    }
  }

  const cat = inferCategory(link);

  if (cat === 'note-note') {
    if (link.maturity === 'unresolved') {
      return 'hsla(38, 92%, 50%, 0.6)';
    }
    const r4Type = mapToR4RelationType(link.relationType);
    switch (r4Type) {
      case 'tension':
        return TENSION_COLOR;
      case 'source':
        return withAlpha(colors.link, 0.7);
      case 'approfondissement':
      default:
        return withAlpha(colors.textSubtle, 0.6);
    }
  }

  if (cat === 'note-concept') {
    return withAlpha(colors.textMuted, 0.5);
  }

  if (cat === 'concept-concept') {
    const crt = link.conceptRelationType;
    if (crt === 'broader' || crt === 'narrower') {
      return withAlpha(colors.accentPrimary, 0.6);
    }
    if (crt === 'related') {
      return withAlpha(colors.accentPrimary, 0.3);
    }
    return withAlpha(colors.accentPrimary, 0.4);
  }

  return colors.borderStrong;
}

/** Retourne l'epaisseur d'un lien selon sa categorie (R4). */
export function getLinkWidth(link: ForceGraphLink): number {
  // US-002 EPIC-OBS-009 — Épaisseur fixe 1.5px pour les doublons sémantiques
  if (link.edgeType === 'duplicate') {
    return 1.5;
  }

  // TS-003 EPIC-OBS-009 — Épaisseur fixe 1px pour les relations inférées
  if (link.edgeType === 'inferred_relation') {
    return 1;
  }

  // TS-006 EPIC-037 — Épaisseur fixe 2px pour les bisociations
  if (link.edgeType === 'bisociation') {
    return 2;
  }

  const cat = inferCategory(link);

  if (cat === 'note-note') {
    if (link.maturity) {
      switch (link.maturity) {
        case 'unresolved':
          return 0.8;
        case 'raw':
          return 1;
        case 'ai_typed':
          return 1.5;
        case 'user_typed':
          return 2.5;
      }
    }
    const r4Type = mapToR4RelationType(link.relationType);
    return r4Type === 'tension' || r4Type === 'source' ? 1.5 : 1;
  }

  if (cat === 'note-concept') {
    return 0.8;
  }

  if (cat === 'concept-concept') {
    const crt = link.conceptRelationType;
    if (crt === 'broader' || crt === 'narrower') return 1.5;
    if (crt === 'related') return 0.5;
    return 1;
  }

  return 1;
}

/** Retourne le pattern de tirets (null = ligne pleine) (R4). */
export function getLinkDash(link: ForceGraphLink): number[] | null {
  // US-002 EPIC-OBS-009 — Tirets [5,4] pour les doublons sémantiques
  if (link.edgeType === 'duplicate') {
    return [5, 4];
  }

  // TS-003 EPIC-OBS-009 — Tirets [4,3] pour les relations inférées (style pointillé distinctif)
  if (link.edgeType === 'inferred_relation') {
    return [4, 3];
  }

  // TS-006 EPIC-037 — Tirets [6,3] pour pending, ligne pleine pour confirmed
  if (link.edgeType === 'bisociation') {
    return link.bisociationStatus === 'confirmed' ? null : [6, 3];
  }

  if (link.maturity === 'unresolved') {
    return [4, 4];
  }

  const cat = inferCategory(link);

  if (cat === 'note-concept') {
    return [2, 2];
  }

  if (cat === 'concept-concept') {
    return link.conceptRelationType === 'related' ? [2, 2] : null;
  }

  return null;
}

/** Retourne la longueur de la fleche directionnelle (0 = pas de fleche) (R4). */
export function getArrowLength(link: ForceGraphLink): number {
  // US-002 EPIC-OBS-009 — Pas de flèche pour les doublons (relation symétrique)
  if (link.edgeType === 'duplicate') {
    return 0;
  }

  // TS-003 EPIC-OBS-009 — Pas de flèche pour les relations inférées (relation symétrique)
  if (link.edgeType === 'inferred_relation') {
    return 0;
  }

  // TS-006 EPIC-037 — Pas de flèche pour les bisociations (relation symétrique)
  if (link.edgeType === 'bisociation') {
    return 0;
  }

  const cat = inferCategory(link);

  if (cat === 'note-note') {
    return link.relationType ? 3 : 0;
  }

  if (cat === 'concept-concept') {
    const crt = link.conceptRelationType;
    return crt === 'broader' || crt === 'narrower' ? 4 : 0;
  }

  return 0;
}

/** Retourne la courbure d'un lien (0 = droit) (R4). */
export function getLinkCurvature(link: ForceGraphLink): number {
  const cat = inferCategory(link);

  if (cat === 'concept-concept') {
    return link.conceptRelationType === 'related' ? 0.3 : 0;
  }

  return 0;
}

/** Retourne le pattern de tirets pour un lien pulsant (R5). */
export function getPulsingLinkDash(
  link: ForceGraphLink,
  options: LinkRenderOptions
): number[] | null {
  if (!options.pulsingLinks) return null;
  const key = `${link.source}->${link.target}`;
  if (options.pulsingLinks.has(key)) {
    return [4, 4];
  }
  return null;
}

// ─── Argumentative Link Renderers (US-001 EPIC-026) ──────────

/**
 * Couleurs par rôle Toulmin.
 * supported_by : vert (preuves qui appuient)
 * warranted_by : bleu-cyan (principes généraux)
 * rebutted_by  : rouge (objections/contradictions)
 * qualified_by : orange (nuances/conditions)
 */
const ARGUMENTATIVE_ROLE_COLORS: Record<string, string> = {
  supported_by: 'hsla(142, 72%, 45%, 0.85)',
  warranted_by: 'hsla(199, 89%, 48%, 0.85)',
  rebutted_by: 'hsla(0, 84%, 60%, 0.85)',
  qualified_by: 'hsla(38, 92%, 50%, 0.85)',
};

/** Retourne la couleur d'un lien argumentatif selon son rôle Toulmin. */
export function getArgumentativeLinkColor(
  link: ArgumentativeForceLink,
  colors: ThemeColors,
  highlightLinks: Set<ArgumentativeForceLink>,
  isHoverActive: boolean
): string {
  const isHighlighted = highlightLinks.has(link);
  const isDimmed = isHoverActive && !isHighlighted;

  if (isDimmed) {
    return withAlpha(colors.textFaint, 0.08);
  }

  return ARGUMENTATIVE_ROLE_COLORS[link.argumentRole] ?? withAlpha(colors.borderStrong, 0.7);
}

/** Retourne l'épaisseur d'un lien argumentatif (pondérée par la confiance). */
export function getArgumentativeLinkWidth(link: ArgumentativeForceLink): number {
  // Base 1.5, +1 si créé par l'utilisateur (validation explicite), pondéré par confiance
  const base = link.createdBy === 'user' ? 2.5 : 1.5;
  return base * (0.6 + link.confidence * 0.4);
}

/** Retourne le pattern de tirets pour un lien argumentatif.
 * IA : tirets (confiance < 1.0), utilisateur : ligne pleine.
 */
export function getArgumentativeLinkDash(link: ArgumentativeForceLink): number[] | null {
  if (link.createdBy === 'ai') {
    return [5, 3];
  }
  return null; // ligne pleine pour les validations utilisateur
}

/** Retourne la longueur de la flèche pour un lien argumentatif (toujours directionnel). */
export function getArgumentativeArrowLength(): number {
  return 4;
}
