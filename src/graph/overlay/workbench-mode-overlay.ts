// apps/obsidian-plugin/src/graph/overlay/workbench-mode-overlay.ts
// @see IMP-017

import { t, type PlainKey } from '../../i18n';

/** Callback émis quand le mode graphe Workbench (M1/M2/M3) change */
export type WorkbenchGraphModeChangeCallback = (mode: 'M1' | 'M2' | 'M3') => void;
/** Callback émis quand la lentille d'affichage M1 change */
export type LensChangeCallback = (lens: 'notes' | 'concepts') => void;

/** Options du constructeur WorkbenchModeOverlay */
export interface WorkbenchModeOverlayOptions {
  /** Callback émis quand le mode graphe M1/M2/M3 change */
  onWorkbenchGraphModeChange?: WorkbenchGraphModeChangeCallback;
  /** Callback émis quand la lentille d'affichage M1 change (Notes/Concepts) */
  onLensChange?: LensChangeCallback;
  /** Mode initial affiché comme actif (par défaut : 'M1') */
  initialMode?: 'M1' | 'M2' | 'M3';
  /** Lentille initiale affichée comme active (par défaut : 'notes') */
  initialLens?: 'notes' | 'concepts';
}

/**
 * Métadonnées d'un mode (nom affiché + description) : CLÉS i18n traduites à l'affichage
 * (TS-006 EPIC-OBS-006, OBJ-8). Les noms sont les clés PARTAGÉES `workbench.mode.*` (D12 de
 * TS-003 : même nom de mode dans le bandeau du chat et dans l'overlay du graphe).
 */
interface ModeMeta {
  mode: 'M1' | 'M2' | 'M3';
  /** Clé du nom affiché dans le chip (ex: "Conversation", "Vault") */
  nameKey: PlainKey;
  /** Clé de la description longue affichée sous le groupe quand le mode est actif */
  descriptionKey: PlainKey;
  /** Si false, le mode n'est pas affiché dans l'UI (reste utilisable programmatiquement) */
  visible?: boolean;
}

/** Métadonnées d'une lentille */
interface LensMeta {
  lens: 'notes' | 'concepts';
  labelKey: PlainKey;
  descriptionKey: PlainKey;
}

const MODES: ModeMeta[] = [
  {
    mode: 'M1',
    nameKey: 'workbench.mode.M1',
    descriptionKey: 'graph.overlay.mode.M1.description',
  },
  {
    mode: 'M2',
    nameKey: 'workbench.mode.M2',
    descriptionKey: 'graph.overlay.mode.M2.description',
  },
  {
    mode: 'M3',
    nameKey: 'workbench.mode.M3',
    descriptionKey: 'graph.overlay.mode.M3.description',
    visible: false, // M3 masqué tant que l'affichage ne fonctionne pas correctement
  },
];

const LENSES: LensMeta[] = [
  {
    lens: 'concepts',
    labelKey: 'graph.concepts',
    descriptionKey: 'graph.overlay.lens.concepts.description',
  },
  {
    lens: 'notes',
    labelKey: 'graph.notes',
    descriptionKey: 'graph.overlay.lens.notes.description',
  },
];

/**
 * Overlay absolu superposé au canvas du graphe.
 * Affiche les chips de sélection de mode en haut à gauche (toujours visible),
 * avec une description du mode actif, et Notes/Concepts en dessous
 * (visible uniquement en mode Conversation).
 *
 * Remplace la barre d'outils pleine largeur pour les contrôles de mode.
 * Les autres contrôles (filtres, forces, doublons…) sont dans GraphConfigPanel (IMP-012).
 *
 * pointer-events: none sur le conteneur → les clics traversent vers le canvas.
 * pointer-events: all sur les groupes de chips → seuls les chips interceptent les clics.
 *
 * @see IMP-017
 */
export class WorkbenchModeOverlay {
  private readonly overlayEl: HTMLElement;
  private readonly modeGroup: HTMLElement;
  private readonly modeDescriptionEl: HTMLElement;
  private readonly lensGroup: HTMLElement;
  private readonly lensDescriptionEl: HTMLElement;
  private currentMode: 'M1' | 'M2' | 'M3' | null;
  private currentLens: 'notes' | 'concepts';

  constructor(container: HTMLElement, options: WorkbenchModeOverlayOptions) {
    this.currentMode = options.initialMode ?? null;
    this.currentLens = options.initialLens ?? 'notes';

    // Conteneur principal — superposé au canvas, transparent aux clics
    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'relinkia-workbench-overlay';
    container.appendChild(this.overlayEl);

    // Rangée 1 : chips M1 | M2 | M3 (toujours visible)
    const modeBlock = document.createElement('div');
    modeBlock.className = 'relinkia-overlay-block';
    this.overlayEl.appendChild(modeBlock);

    const modeLabel = document.createElement('span');
    modeLabel.className = 'relinkia-overlay-block-label';
    modeLabel.textContent = t('graph.overlay.mode');
    modeBlock.appendChild(modeLabel);

    this.modeGroup = document.createElement('div');
    this.modeGroup.className = 'relinkia-overlay-chip-group';
    modeBlock.appendChild(this.modeGroup);

    for (const meta of MODES) {
      if (meta.visible === false) continue;

      const chip = document.createElement('button');
      chip.className = 'relinkia-overlay-chip relinkia-overlay-chip--simple';
      chip.dataset.overlayMode = meta.mode;
      chip.title = t(meta.descriptionKey);
      chip.textContent = t(meta.nameKey);

      chip.addEventListener('click', () => {
        options.onWorkbenchGraphModeChange?.(meta.mode);
      });
      this.modeGroup.appendChild(chip);
    }

    // Description du mode actif (sous les chips)
    this.modeDescriptionEl = document.createElement('div');
    this.modeDescriptionEl.className = 'relinkia-overlay-description';
    modeBlock.appendChild(this.modeDescriptionEl);

    // Rangée 2 : chips Notes | Concepts (visible uniquement si M1 actif)
    const lensBlock = document.createElement('div');
    lensBlock.className = 'relinkia-overlay-block relinkia-overlay-block--lens';
    this.overlayEl.appendChild(lensBlock);

    const lensLabel = document.createElement('span');
    lensLabel.className = 'relinkia-overlay-block-label';
    lensLabel.textContent = t('graph.overlay.lens');
    lensBlock.appendChild(lensLabel);

    this.lensGroup = document.createElement('div');
    this.lensGroup.className = 'relinkia-overlay-chip-group';
    lensBlock.appendChild(this.lensGroup);

    for (const meta of LENSES) {
      const chip = document.createElement('button');
      chip.className = 'relinkia-overlay-chip relinkia-overlay-chip--simple';
      chip.textContent = t(meta.labelKey);
      chip.dataset.overlayLens = meta.lens;
      chip.title = t(meta.descriptionKey);
      chip.addEventListener('click', () => {
        options.onLensChange?.(meta.lens);
      });
      this.lensGroup.appendChild(chip);
    }

    this.lensDescriptionEl = document.createElement('div');
    this.lensDescriptionEl.className = 'relinkia-overlay-description';
    lensBlock.appendChild(this.lensDescriptionEl);

    // Initialisation de l'état affiché (uniquement si un mode initial est fourni)
    if (this.currentMode) {
      this.setWorkbenchGraphMode(this.currentMode);
    } else {
      // Par défaut, lens caché (mode pas encore initialisé)
      this.lensGroup.classList.add('relinkia-hidden');
      const lensBlock = this.lensGroup.closest<HTMLElement>('.relinkia-overlay-block--lens');
      if (lensBlock) {
        lensBlock.classList.add('relinkia-hidden');
      }
    }
    this.setLens(this.currentLens);
  }

  /**
   * Met à jour le chip de mode actif, la description, et la visibilité du groupe lentille.
   * Appelé depuis GraphView après une transition de mode (applyWorkbenchMode).
   */
  setWorkbenchGraphMode(mode: 'M1' | 'M2' | 'M3'): void {
    this.currentMode = mode;
    this.modeGroup.querySelectorAll<HTMLElement>('.relinkia-overlay-chip').forEach((chip) => {
      chip.classList.toggle('relinkia-overlay-chip--active', chip.dataset.overlayMode === mode);
    });
    const meta = MODES.find((m) => m.mode === mode);
    // Description simple (pas de préfixe nom, le chip affiche déjà le nom)
    this.modeDescriptionEl.textContent = meta ? t(meta.descriptionKey) : '';

    // Visibilité du bloc lentille (M1 uniquement)
    const lensBlock = this.lensGroup.closest<HTMLElement>('.relinkia-overlay-block--lens');
    // Visible = display de la feuille de style (flex) ; masqué = classe d'état `relinkia-hidden`
    const hidden = mode !== 'M1';
    if (lensBlock) {
      lensBlock.classList.toggle('relinkia-hidden', hidden);
    }
    // Appliqué aussi au groupe lentille (pour compat avec la logique d'origine)
    this.lensGroup.classList.toggle('relinkia-hidden', hidden);
  }

  /**
   * Met à jour le chip de lentille actif et la description.
   * Appelé depuis GraphView après un changement de lentille (handleLensChange, applyWorkbenchMode).
   */
  setLens(lens: 'notes' | 'concepts'): void {
    this.currentLens = lens;
    this.lensGroup.querySelectorAll<HTMLElement>('.relinkia-overlay-chip').forEach((chip) => {
      chip.classList.toggle('relinkia-overlay-chip--active', chip.dataset.overlayLens === lens);
    });
    const meta = LENSES.find((l) => l.lens === lens);
    this.lensDescriptionEl.textContent = meta ? t(meta.descriptionKey) : '';
  }

  /**
   * Active ou désactive les chips de lentille pendant un rendu.
   * Implémente RC-1 : prévient les clics parasites pendant la transition Notes/Concepts.
   */
  setLensDisabled(disabled: boolean): void {
    this.lensGroup.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.disabled = disabled;
      btn.classList.toggle('relinkia-overlay-chip--disabled', disabled);
    });
  }

  /** Retire l'overlay du DOM et libère les ressources. */
  destroy(): void {
    this.overlayEl.remove();
  }
}
