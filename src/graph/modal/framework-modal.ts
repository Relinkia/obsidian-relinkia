// Source : nouveau fichier — FrameworkModal M3 cadre analytique
// Utilise new Modal(app) d'Obsidian (overlay natif + Echap + focus)
// @see TS-005 EPIC-OBS-009

import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import type { FrameworkPosition } from '../engine/pixi-graph-engine';
import type { ForceGraphNode } from '../renderers/renderer-types';
import { t, type PlainKey } from '../../i18n';

/**
 * Interface structurelle minimale pour le moteur graphe utilisé par FrameworkModal.
 * Permet de découpler FrameworkModal du type concret (GraphEngine ou PixiGraphEngine).
 * @see KO C5-1 REVIEW-TS-008
 */
interface FrameworkGraphEngine {
  getNodes(): ForceGraphNode[];
  clearFramework(): void;
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Définition d'un axe analytique avec ses deux pôles */
export interface FrameworkAxis {
  /** Pôle négatif (gauche / bas) */
  negative: string;
  /** Pôle positif (droite / haut) */
  positive: string;
}

/**
 * Preset analytique. Libellé : `labelKey` (clé i18n, presets par défaut du plugin, traduits à
 * l'affichage — TS-006 EPIC-OBS-006) ou `label` (nom servi par le catalogue de l'API, affiché
 * tel quel : donnée serveur, jamais traduite).
 */
export interface FrameworkPreset {
  id: string;
  label?: string;
  labelKey?: PlainKey;
  xAxis: FrameworkAxis;
  yAxis: FrameworkAxis;
}

/** Callback appelé quand le cadre est appliqué */
export type FrameworkApplyCallback = (positions: FrameworkPosition[]) => void;

/**
 * IMP-058 (part 3) — item du catalogue servi par `GET /api/ai/frameworks`.
 * Type dédié (isolation stricte du plugin : aucun import depuis les libs du monorepo).
 */
export interface FrameworkCatalogItem {
  name: string;
  axes: Array<{ name: string; description?: string; pole1?: string; pole2?: string }>;
}

/** Client HTTP minimal requis par le modal (sous-ensemble de RelinkiaApiClient). */
export interface FrameworkCatalogClient {
  get<T>(path: string): Promise<T>;
}

// ─── Presets prédéfinis ───────────────────────────────────────────────────────
// Pôles des axes : données internes de positionnement, jamais affichées (seul le libellé du
// preset l'est) — hors périmètre de la traduction (TS-006 EPIC-OBS-006, D4).

export const FRAMEWORK_PRESETS: FrameworkPreset[] = [
  {
    id: 'dialectique',
    labelKey: 'framework.preset.dialectique',
    xAxis: { negative: 'Opposition', positive: 'Synthèse' },
    yAxis: { negative: 'Concret', positive: 'Abstrait' },
  },
  {
    id: 'cartesien',
    labelKey: 'framework.preset.cartesien',
    xAxis: { negative: 'Cause', positive: 'Effet' },
    yAxis: { negative: 'Local', positive: 'Global' },
  },
  {
    id: 'chronologique',
    labelKey: 'framework.preset.chronologique',
    xAxis: { negative: 'Passé', positive: 'Futur' },
    yAxis: { negative: 'Individuel', positive: 'Collectif' },
  },
];

/** Libellé affiché d'un preset : clé traduite (preset du plugin) ou nom servi (catalogue de l'API). */
export function presetLabel(preset: FrameworkPreset): string {
  return preset.labelKey ? t(preset.labelKey) : (preset.label ?? preset.id);
}

// ─── FrameworkModal ───────────────────────────────────────────────────────────

/**
 * Modal Obsidian pour la configuration du cadre analytique M3.
 *
 * Propose des presets prédéfinis (Dialectique, Cartésien, Chronologique)
 * et un mode personnalisé avec 4 pôles libres.
 *
 * Au clic "Appliquer", distribue les nœuds du graphe selon le cadre sélectionné
 * en appelant `engine.applyFramework()` avec des positions normalisées [-1, 1].
 *
 * @see TS-005 EPIC-OBS-009
 */
export class FrameworkModal extends Modal {
  private engine: FrameworkGraphEngine;
  private onApply: FrameworkApplyCallback;
  private selectedPreset: FrameworkPreset | null = null;

  // IMP-058 (part 3) — presets servis par le catalogue unifié (fin du catalogue divergent du
  // plugin). Client optionnel : sans lui (tests), on retombe sur les presets par défaut.
  private apiClient: FrameworkCatalogClient | null;
  private presets: FrameworkPreset[] = FRAMEWORK_PRESETS;
  private presetsRow: HTMLElement | null = null;

  // Champs personnalisés
  private customXNeg: HTMLInputElement | null = null;
  private customXPos: HTMLInputElement | null = null;
  private customYNeg: HTMLInputElement | null = null;
  private customYPos: HTMLInputElement | null = null;

  constructor(
    app: App,
    engine: FrameworkGraphEngine,
    onApply: FrameworkApplyCallback,
    apiClient?: FrameworkCatalogClient
  ) {
    super(app);
    this.engine = engine;
    this.onApply = onApply;
    this.apiClient = apiClient ?? null;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.className = 'relinkia-framework-modal';

    // Titre
    const titleEl = document.createElement('h2');
    titleEl.className = 'relinkia-framework-modal-title';
    titleEl.textContent = t('framework.title');
    contentEl.appendChild(titleEl);

    // Section presets
    const presetsSection = document.createElement('div');
    presetsSection.className = 'relinkia-framework-modal-presets';

    const presetsLabel = document.createElement('p');
    presetsLabel.className = 'relinkia-framework-modal-label';
    presetsLabel.textContent = t('framework.presets');
    presetsSection.appendChild(presetsLabel);

    const presetsRow = document.createElement('div');
    presetsRow.className = 'relinkia-framework-modal-presets-row';
    this.presetsRow = presetsRow;

    // Rendu initial : presets par défaut (immédiat, synchrone).
    this.renderPresetButtons();
    presetsSection.appendChild(presetsRow);
    contentEl.appendChild(presetsSection);

    // IMP-058 (part 3) : basculer sur le catalogue servi si un client est fourni (best-effort —
    // en cas d'échec réseau on conserve les presets par défaut déjà affichés).
    void this.loadServedCatalog();

    // Section personnalisée
    const customSection = document.createElement('div');
    customSection.className = 'relinkia-framework-modal-custom';

    const customLabel = document.createElement('p');
    customLabel.className = 'relinkia-framework-modal-label';
    customLabel.textContent = t('framework.custom');
    customSection.appendChild(customLabel);

    const customGrid = document.createElement('div');
    customGrid.className = 'relinkia-framework-modal-custom-grid';

    this.customYPos = this.createTextField(
      customGrid,
      t('framework.pole.top'),
      'relinkia-framework-modal-input--ytop'
    );
    this.customXNeg = this.createTextField(
      customGrid,
      t('framework.pole.left'),
      'relinkia-framework-modal-input--xleft'
    );
    this.customXPos = this.createTextField(
      customGrid,
      t('framework.pole.right'),
      'relinkia-framework-modal-input--xright'
    );
    this.customYNeg = this.createTextField(
      customGrid,
      t('framework.pole.bottom'),
      'relinkia-framework-modal-input--ybottom'
    );

    customSection.appendChild(customGrid);

    // Désélectionner le preset si un champ personnalisé est rempli
    const onCustomInput = () => {
      this.selectedPreset = null;
      presetsRow.querySelectorAll('.relinkia-framework-modal-preset-btn').forEach((b) => {
        b.classList.remove('relinkia-framework-modal-preset-btn--active');
      });
    };
    this.customXNeg.addEventListener('input', onCustomInput);
    this.customXPos.addEventListener('input', onCustomInput);
    this.customYNeg.addEventListener('input', onCustomInput);
    this.customYPos.addEventListener('input', onCustomInput);

    contentEl.appendChild(customSection);

    // Boutons d'action
    const actionsEl = document.createElement('div');
    actionsEl.className = 'relinkia-framework-modal-actions';

    const resetBtn = document.createElement('button');
    resetBtn.className = 'relinkia-framework-modal-reset-btn';
    resetBtn.textContent = t('common.reset');
    resetBtn.addEventListener('click', () => {
      this.engine.clearFramework();
      this.close();
    });

    const applyBtn = document.createElement('button');
    applyBtn.className = 'relinkia-framework-modal-apply-btn';
    applyBtn.textContent = t('common.apply');
    applyBtn.addEventListener('click', () => {
      this.applyFramework();
    });

    actionsEl.appendChild(resetBtn);
    actionsEl.appendChild(applyBtn);
    contentEl.appendChild(actionsEl);
  }

  onClose(): void {
    this.contentEl.empty();
    this.selectedPreset = null;
    this.presetsRow = null;
    this.presets = FRAMEWORK_PRESETS;
    this.customXNeg = null;
    this.customXPos = null;
    this.customYNeg = null;
    this.customYPos = null;
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private selectPreset(preset: FrameworkPreset): void {
    this.selectedPreset = preset;
  }

  /**
   * IMP-058 (part 3) — (re)construit les boutons de presets depuis `this.presets`.
   * Idempotent : vide la rangée avant de reconstruire (permet le rafraîchissement après fetch).
   */
  private renderPresetButtons(): void {
    const presetsRow = this.presetsRow;
    if (!presetsRow) return;
    presetsRow.empty();

    for (const preset of this.presets) {
      const btn = document.createElement('button');
      btn.className = 'relinkia-framework-modal-preset-btn';
      btn.textContent = presetLabel(preset);
      btn.dataset.presetId = preset.id;
      btn.addEventListener('click', () => {
        this.selectPreset(preset);
        // Mettre à jour l'état visuel
        presetsRow.querySelectorAll('.relinkia-framework-modal-preset-btn').forEach((b) => {
          b.classList.remove('relinkia-framework-modal-preset-btn--active');
        });
        btn.classList.add('relinkia-framework-modal-preset-btn--active');
        // Vider les champs personnalisés
        if (this.customXNeg) this.customXNeg.value = '';
        if (this.customXPos) this.customXPos.value = '';
        if (this.customYNeg) this.customYNeg.value = '';
        if (this.customYPos) this.customYPos.value = '';
      });
      presetsRow.appendChild(btn);
    }
  }

  /**
   * IMP-058 (part 3) — récupère le catalogue unifié (`GET /api/ai/frameworks`) et remplace les
   * presets par défaut. Best-effort : sans client, ou en cas d'erreur, on garde les presets par
   * défaut déjà affichés. Ne rafraîchit que si le modal est toujours ouvert (presetsRow présent).
   */
  private async loadServedCatalog(): Promise<void> {
    if (!this.apiClient) return;
    try {
      const items = await this.apiClient.get<FrameworkCatalogItem[]>('ai/frameworks');
      const mapped = this.mapCatalogToPresets(items);
      if (mapped.length === 0 || !this.presetsRow) return;
      this.presets = mapped;
      this.selectedPreset = null;
      this.renderPresetButtons();
    } catch {
      // silencieux — presets par défaut conservés (isolation stricte : pas de dépendance UI lourde)
    }
  }

  /** Convertit les items du catalogue vers la forme bi-axes du modal plugin. */
  private mapCatalogToPresets(items: FrameworkCatalogItem[]): FrameworkPreset[] {
    return items
      .filter((item) => Array.isArray(item.axes) && item.axes.length >= 1)
      .map((item) => {
        const toAxis = (a?: FrameworkCatalogItem['axes'][number]): FrameworkAxis => ({
          negative: a?.pole1 ?? a?.description ?? a?.name ?? '',
          positive: a?.pole2 ?? '',
        });
        // Cadre mono-axe : le second axe retombe sur le premier (grille 2D exige 2 axes).
        const xAxis = toAxis(item.axes[0]);
        const yAxis = toAxis(item.axes[1] ?? item.axes[0]);
        return {
          id: item.name.toLowerCase().replace(/\s+/g, '-'),
          label: item.name,
          xAxis,
          yAxis,
        };
      });
  }

  /**
   * Calcule les positions normalisées des nœuds et appelle `onApply`.
   *
   * Approche : distribuer les nœuds uniformément dans la grille [-1, 1] × [-1, 1].
   * Les nœuds sont triés par leur position courante (x puis y) pour une distribution cohérente.
   */
  private applyFramework(): void {
    const nodes = this.engine.getNodes();
    if (nodes.length === 0) return;

    // Résoudre les axes (preset ou personnalisé)
    let xAxis: FrameworkAxis | null = null;
    let yAxis: FrameworkAxis | null = null;

    if (this.selectedPreset) {
      xAxis = this.selectedPreset.xAxis;
      yAxis = this.selectedPreset.yAxis;
    } else {
      // Mode personnalisé : vérifier que les 4 champs sont remplis
      const xNegVal = this.customXNeg?.value.trim();
      const xPosVal = this.customXPos?.value.trim();
      const yNegVal = this.customYNeg?.value.trim();
      const yPosVal = this.customYPos?.value.trim();
      if (!xNegVal || !xPosVal || !yNegVal || !yPosVal) return;
      xAxis = { negative: xNegVal, positive: xPosVal };
      yAxis = { negative: yNegVal, positive: yPosVal };
    }

    if (!xAxis || !yAxis) return;

    // Distribuer les nœuds uniformément sur une grille [-1, 1]
    const positions = this.distributeNodesOnGrid(nodes.map((n) => n.id));
    this.onApply(positions);
    this.close();
  }

  /**
   * Distribue uniformément N nœuds sur une grille carrée dans [-1, 1] × [-1, 1].
   * Trie les nœuds par position courante x pour une distribution cohérente.
   */
  private distributeNodesOnGrid(nodeIds: string[]): FrameworkPosition[] {
    const n = nodeIds.length;
    if (n === 0) return [];

    // Grille carrée minimale
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);

    return nodeIds.map((nodeId, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      // Normaliser en [-1, 1]
      const xNorm = cols === 1 ? 0 : (col / (cols - 1)) * 2 - 1;
      const yNorm = rows === 1 ? 0 : (row / (rows - 1)) * 2 - 1;
      return { nodeId, xNorm, yNorm };
    });
  }

  private createTextField(parent: HTMLElement, placeholder: string, cls: string): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.className = `relinkia-framework-modal-input ${cls}`;
    parent.appendChild(input);
    return input;
  }
}
