// Panneau de configuration du graphe aligné sur le graphe natif Obsidian
// @see IMP-012

import type { GraphFilterState } from '../engine/graph-filter';
// Imports depuis graph-force-types.ts (évite l'import circulaire avec graph-engine.ts)
import type { GraphForceParams } from './graph-force-types';
import { DEFAULT_FORCE_PARAMS } from './graph-force-types';
import { t } from '../../i18n';

// ─── Types publics exportés ───────────────────────────────────

export type { GraphForceParams } from './graph-force-types';
export { DEFAULT_FORCE_PARAMS } from './graph-force-types';

/** État accordion persisté pour une section */
export interface SectionAccordionState {
  /** Identifiant unique de la section */
  key: string;
  /** true = section dépliée */
  expanded: boolean;
}

/** Callback appelé quand un filtre nœud change */
export type ConfigFilterChangeCallback = (filterState: GraphFilterState) => void;

/** Callback appelé quand les paramètres de force changent */
export type ConfigForceChangeCallback = (params: GraphForceParams) => void;

/** Callback appelé quand l'état accordion d'une section change */
export type SectionToggleCallback = (key: string, expanded: boolean) => void;

/** Options du constructeur GraphConfigPanel */
export interface GraphConfigPanelOptions {
  /** Référence au GraphFilterState du GraphView */
  filterState: GraphFilterState;
  /** Appelé quand un filtre change (le parent relance applyFilters) */
  onFilterChange: ConfigFilterChangeCallback;
  /** Appelé quand les paramètres de force changent */
  onForceChange: ConfigForceChangeCallback;
  /** Appelé quand l'accordion d'une section bascule (pour persistance) */
  onSectionToggle: SectionToggleCallback;
  /** État initial des sections accordion (restauré depuis data.json) */
  initialSectionStates?: SectionAccordionState[];
  /** Paramètres de force initiaux (restaurés depuis data.json) */
  initialForceParams?: Partial<GraphForceParams>;
}

// ─── Classe GraphConfigPanel ─────────────────────────────────

/**
 * Panneau de configuration flottant du graphe Relinkia.
 * Reproduit le comportement du panneau natif Obsidian :
 * - Position absolue top-right dans le graphContainer
 * - En-tête avec bouton reset (↺) et bouton fermer (✕)
 * - Sections accordion repliables (Filtres / Afficher / Forces)
 * - Fermeture sur clic extérieur
 *
 * @see IMP-012
 */
export class GraphConfigPanel {
  private panelEl: HTMLElement | null = null;
  private container: HTMLElement;
  private filterState: GraphFilterState;
  private onFilterChange: ConfigFilterChangeCallback;
  private onForceChange: ConfigForceChangeCallback;
  private onSectionToggle: SectionToggleCallback;
  private forceParams: GraphForceParams;
  private sectionStates: Map<string, boolean> = new Map();

  /** Écoute le clic extérieur pour fermer le panneau */
  private handleOutsideClick: (e: MouseEvent) => void;

  constructor(container: HTMLElement, options: GraphConfigPanelOptions) {
    this.container = container;
    this.filterState = options.filterState;
    this.onFilterChange = options.onFilterChange;
    this.onForceChange = options.onForceChange;
    this.onSectionToggle = options.onSectionToggle;

    // Initialiser les paramètres de force
    this.forceParams = {
      ...DEFAULT_FORCE_PARAMS,
      ...options.initialForceParams,
    };

    // Restaurer l'état accordion depuis les options (ou tout déplié par défaut)
    const defaultSections: SectionAccordionState[] = [
      { key: 'filters', expanded: true },
      { key: 'display', expanded: true },
      { key: 'forces', expanded: false },
    ];
    const initial = options.initialSectionStates ?? defaultSections;
    for (const s of initial) {
      this.sectionStates.set(s.key, s.expanded);
    }

    this.handleOutsideClick = (e: MouseEvent) => {
      if (this.panelEl && !this.panelEl.contains(e.target as Node)) {
        this.close();
      }
    };
  }

  // ─── API publique ─────────────────────────────────────────

  /** Ouvre le panneau (le crée si nécessaire). */
  open(): void {
    if (this.panelEl) return; // déjà ouvert
    this.panelEl = this.buildPanel();
    this.container.appendChild(this.panelEl);

    // Écouter les clics extérieurs (setTimeout pour éviter la fermeture immédiate)
    setTimeout(() => {
      document.addEventListener('click', this.handleOutsideClick);
    }, 0);
  }

  /** Ferme et supprime le panneau du DOM. */
  close(): void {
    document.removeEventListener('click', this.handleOutsideClick);
    this.panelEl?.remove();
    this.panelEl = null;
  }

  /** Bascule ouvert/fermé. */
  toggle(): void {
    if (this.panelEl) {
      this.close();
    } else {
      this.open();
    }
  }

  /** true si le panneau est actuellement ouvert. */
  get isOpen(): boolean {
    return this.panelEl !== null;
  }

  /**
   * Recrée le panneau pour refléter un changement d'état externe
   * (ex: thème changé, filterState rechargé).
   */
  refresh(): void {
    if (!this.panelEl) return;
    this.close();
    this.open();
  }

  /**
   * Détruit proprement le panneau (appelé depuis GraphView.onClose).
   */
  destroy(): void {
    this.close();
  }

  // ─── Construction DOM ────────────────────────────────────

  private buildPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'relinkia-config-panel';

    panel.appendChild(this.buildHeader());
    panel.appendChild(this.buildFiltersSection());
    panel.appendChild(this.buildDisplaySection());
    panel.appendChild(this.buildForcesSection());

    return panel;
  }

  private buildHeader(): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-config-panel-header';

    const title = document.createElement('span');
    title.className = 'relinkia-config-panel-title';
    title.textContent = t('graph.config.title');

    const actions = document.createElement('div');
    actions.className = 'relinkia-config-panel-actions';

    const resetBtn = document.createElement('button');
    resetBtn.className = 'relinkia-config-panel-btn';
    resetBtn.title = t('graph.config.reset');
    resetBtn.textContent = '↺';
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handleReset();
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'relinkia-config-panel-btn';
    closeBtn.title = t('graph.config.close');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    actions.appendChild(resetBtn);
    actions.appendChild(closeBtn);
    header.appendChild(title);
    header.appendChild(actions);
    return header;
  }

  /**
   * Crée une section accordion générique.
   *
   * @param title - Titre affiché dans le header de section
   * @param key - Clé unique pour la persistance de l'état
   * @param buildContent - Callback qui construit le contenu de la section
   * @returns L'élément section complet
   */
  private buildSection(
    title: string,
    key: string,
    buildContent: (body: HTMLElement) => void
  ): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-config-section';

    const isExpanded = this.sectionStates.get(key) ?? true;

    const sectionHeader = document.createElement('div');
    sectionHeader.className = 'relinkia-config-section-header';

    const chevron = document.createElement('span');
    chevron.className = 'relinkia-config-section-chevron';
    chevron.textContent = isExpanded ? '∨' : '›';

    const label = document.createElement('span');
    label.className = 'relinkia-config-section-label';
    label.textContent = title;

    sectionHeader.appendChild(chevron);
    sectionHeader.appendChild(label);

    const body = document.createElement('div');
    body.className = 'relinkia-config-section-body';
    // Visible = display de la feuille de style (flex) ; replié = classe d'état `relinkia-hidden`
    body.classList.toggle('relinkia-hidden', !isExpanded);

    buildContent(body);

    sectionHeader.addEventListener('click', (e) => {
      e.stopPropagation();
      const expanded = body.classList.contains('relinkia-hidden');
      body.classList.toggle('relinkia-hidden', !expanded);
      chevron.textContent = expanded ? '∨' : '›';
      this.sectionStates.set(key, expanded);
      this.onSectionToggle(key, expanded);
    });

    section.appendChild(sectionHeader);
    section.appendChild(body);
    return section;
  }

  // ─── Section Filtres ──────────────────────────────────────

  private buildFiltersSection(): HTMLElement {
    return this.buildSection(t('graph.config.section.filters'), 'filters', (body) => {
      body.classList.add('relinkia-config-section-body--column');

      // Ligne toggles types de nœuds
      const toggleRow = document.createElement('div');
      toggleRow.className = 'relinkia-config-row';
      toggleRow.appendChild(
        this.createCheckbox(t('graph.notes'), this.filterState.showNotes, (v) => {
          this.filterState.showNotes = v;
          this.onFilterChange(this.filterState);
        })
      );
      toggleRow.appendChild(
        this.createCheckbox(t('graph.concepts'), this.filterState.showConcepts, (v) => {
          this.filterState.showConcepts = v;
          this.onFilterChange(this.filterState);
        })
      );
      toggleRow.appendChild(
        this.createCheckbox(
          t('graph.config.filter.ai'),
          this.filterState.showAISuggestions,
          (v) => {
            this.filterState.showAISuggestions = v;
            this.onFilterChange(this.filterState);
          }
        )
      );
      toggleRow.appendChild(
        this.createCheckbox(t('graph.config.filter.orphans'), this.filterState.showOrphans, (v) => {
          this.filterState.showOrphans = v;
          this.onFilterChange(this.filterState);
        })
      );
      body.appendChild(toggleRow);

      // Slider confiance
      body.appendChild(
        this.createSlider({
          label: t('graph.config.minConfidence'),
          min: 0,
          max: 1,
          step: 0.05,
          value: this.filterState.minConfidence,
          format: (v) => `${Math.round(v * 100)}%`,
          onChange: (v) => {
            this.filterState.minConfidence = v;
            this.onFilterChange(this.filterState);
          },
        })
      );

      // Champ recherche
      body.appendChild(this.createSearchInput());

      // Bloc filtre par période de composition — EPIC-069 US-001
      body.appendChild(this.buildPeriodBlock());
    });
  }

  // ─── Section Afficher ─────────────────────────────────────

  private buildDisplaySection(): HTMLElement {
    return this.buildSection(t('graph.config.section.display'), 'display', (body) => {
      body.classList.add('relinkia-config-section-body--column');

      // Profondeur (visible principalement en mode local, mais exposé ici)
      body.appendChild(
        this.createNumberInput({
          label: t('graph.config.depth'),
          min: 1,
          max: 5,
          value: 1,
          onChange: (_v) => {
            // La profondeur est gérée par GraphView.handleDepthChange
            // Ce contrôle appelle onFilterChange pour que GraphView se synchronise
            this.onFilterChange(this.filterState);
          },
        })
      );
    });
  }

  // ─── Section Forces ───────────────────────────────────────

  private buildForcesSection(): HTMLElement {
    return this.buildSection(t('graph.config.section.forces'), 'forces', (body) => {
      body.classList.add('relinkia-config-section-body--column');

      // Répulsion (chargeStrength — négatif)
      body.appendChild(
        this.createSlider({
          label: t('graph.config.repulsion'),
          min: -300,
          max: -10,
          step: 10,
          value: this.forceParams.chargeStrength,
          format: (v) => String(Math.round(v)),
          onChange: (v) => {
            this.forceParams.chargeStrength = v;
            this.onForceChange({ ...this.forceParams });
          },
        })
      );

      // Distance des liens (linkDistance)
      body.appendChild(
        this.createSlider({
          label: t('graph.config.attraction'),
          min: 20,
          max: 200,
          step: 5,
          value: this.forceParams.linkDistance,
          format: (v) => `${Math.round(v)} px`,
          onChange: (v) => {
            this.forceParams.linkDistance = v;
            this.onForceChange({ ...this.forceParams });
          },
        })
      );

      // Vitesse de refroidissement (alphaDecay)
      body.appendChild(
        this.createSlider({
          label: t('graph.config.speed'),
          min: 0.005,
          max: 0.1,
          step: 0.005,
          value: this.forceParams.alphaDecay,
          format: (v) => v.toFixed(3),
          onChange: (v) => {
            this.forceParams.alphaDecay = v;
            this.onForceChange({ ...this.forceParams });
          },
        })
      );
    });
  }

  // ─── Bloc Période (filtrage temporel) ──────────────────────

  private buildPeriodBlock(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'relinkia-config-period';

    const periodLabel = document.createElement('span');
    periodLabel.className = 'relinkia-config-label';
    periodLabel.textContent = t('graph.config.period');
    wrapper.appendChild(periodLabel);

    const row = document.createElement('div');
    row.className = 'relinkia-config-period-row';

    const fromLabel = document.createElement('span');
    fromLabel.className = 'relinkia-config-label relinkia-config-label--secondary';
    fromLabel.textContent = t('graph.config.from');

    const fromInput = document.createElement('input');
    fromInput.type = 'number';
    fromInput.className = 'relinkia-config-year-input';
    fromInput.placeholder = t('graph.config.year');
    fromInput.min = '0';
    fromInput.max = '9999';
    if (this.filterState.dateFrom != null) {
      fromInput.value = String(this.filterState.dateFrom);
    }
    fromInput.addEventListener('change', () => {
      const raw = fromInput.value.trim();
      this.filterState.dateFrom = raw === '' ? null : parseInt(raw, 10);
      this.onFilterChange(this.filterState);
    });

    const toLabel = document.createElement('span');
    toLabel.className = 'relinkia-config-label relinkia-config-label--secondary';
    toLabel.textContent = t('graph.config.to');

    const toInput = document.createElement('input');
    toInput.type = 'number';
    toInput.className = 'relinkia-config-year-input';
    toInput.placeholder = t('graph.config.year');
    toInput.min = '0';
    toInput.max = '9999';
    if (this.filterState.dateTo != null) {
      toInput.value = String(this.filterState.dateTo);
    }
    toInput.addEventListener('change', () => {
      const raw = toInput.value.trim();
      this.filterState.dateTo = raw === '' ? null : parseInt(raw, 10);
      this.onFilterChange(this.filterState);
    });

    row.appendChild(fromLabel);
    row.appendChild(fromInput);
    row.appendChild(toLabel);
    row.appendChild(toInput);
    wrapper.appendChild(row);

    return wrapper;
  }

  // ─── Contrôles réutilisables ──────────────────────────────

  private createCheckbox(
    label: string,
    initialValue: boolean,
    onChange: (checked: boolean) => void
  ): HTMLElement {
    const wrapper = document.createElement('label');
    wrapper.className = 'relinkia-config-toggle';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = initialValue;
    checkbox.className = 'relinkia-config-checkbox';
    checkbox.addEventListener('change', () => onChange(checkbox.checked));

    const text = document.createElement('span');
    text.className = 'relinkia-config-label';
    text.textContent = label;

    wrapper.appendChild(checkbox);
    wrapper.appendChild(text);
    return wrapper;
  }

  private createSlider(opts: {
    label: string;
    min: number;
    max: number;
    step: number;
    value: number;
    format: (v: number) => string;
    onChange: (v: number) => void;
  }): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'relinkia-config-slider-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'relinkia-config-label';
    labelEl.textContent = opts.label;

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'relinkia-config-slider';
    slider.min = String(opts.min);
    slider.max = String(opts.max);
    slider.step = String(opts.step);
    slider.value = String(opts.value);

    const valueEl = document.createElement('span');
    valueEl.className = 'relinkia-config-slider-value';
    valueEl.textContent = opts.format(opts.value);

    slider.addEventListener('input', () => {
      const v = parseFloat(slider.value);
      valueEl.textContent = opts.format(v);
      opts.onChange(v);
    });

    wrapper.appendChild(labelEl);
    wrapper.appendChild(slider);
    wrapper.appendChild(valueEl);
    return wrapper;
  }

  private createSearchInput(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'relinkia-config-search';

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = t('graph.config.search');
    input.className = 'relinkia-config-search-input';
    input.value = this.filterState.searchQuery;
    input.addEventListener('input', () => {
      this.filterState.searchQuery = input.value;
      this.onFilterChange(this.filterState);
    });

    wrapper.appendChild(input);
    return wrapper;
  }

  private createNumberInput(opts: {
    label: string;
    min: number;
    max: number;
    value: number;
    onChange: (v: number) => void;
  }): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'relinkia-config-number-row';

    const labelEl = document.createElement('span');
    labelEl.className = 'relinkia-config-label';
    labelEl.textContent = opts.label;

    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'relinkia-config-number-input';
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.value = String(opts.value);

    input.addEventListener('change', () => {
      const v = parseInt(input.value, 10);
      if (!isNaN(v)) {
        opts.onChange(v);
      }
    });

    wrapper.appendChild(labelEl);
    wrapper.appendChild(input);
    return wrapper;
  }

  // ─── Reset ────────────────────────────────────────────────

  private handleReset(): void {
    // Réinitialiser les filtres
    this.filterState.reset();
    this.onFilterChange(this.filterState);

    // Réinitialiser les forces
    this.forceParams = { ...DEFAULT_FORCE_PARAMS };
    this.onForceChange({ ...this.forceParams });

    // Reconstruire le panneau pour refléter les nouvelles valeurs
    this.refresh();
  }
}
