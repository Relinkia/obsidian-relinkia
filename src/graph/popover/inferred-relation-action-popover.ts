// Source: nouveau fichier — popover d'action sur les relations inférées entre concepts
// Pattern: bisociation-validation-popover.ts (même structure vanilla TS)
// @see TS-003 EPIC-OBS-009

import type { InferredRelationForceLink } from '../renderers/renderer-types';
import type { RelinkiaApiClient } from '../../services/api-client';
import { conceptRelationTypeLabel } from '../renderers/link-renderers';
import { reportRejection } from '../../utils/report-rejection';
import { t } from '../../i18n';

/** Callback appelé après une action réussie sur la relation inférée */
export type InferredRelationActionCallback = (action: 'validated' | 'ignored') => void;

/**
 * Popover d'action sur les relations inférées entre concepts (arêtes pointillées).
 *
 * Composant vanilla TypeScript autonome.
 * S'ouvre sur clic d'une arête inférée dans le graphe en lentille Concepts.
 *
 * Actions disponibles :
 * - "Valider" : appelle POST /graph/concept-lens/relations et rend l'arête solide
 * - "Ignorer" : appelle DELETE /graph/concept-lens/relations et supprime l'arête
 *
 * Pattern identique à BisociationValidationPopover.
 *
 * @see TS-003 EPIC-OBS-009
 */
export class InferredRelationActionPopover {
  private popoverEl: HTMLElement | null = null;
  private container: HTMLElement;
  private currentLink: InferredRelationForceLink | null = null;
  private apiClient: RelinkiaApiClient | null = null;
  private onAction: InferredRelationActionCallback | null = null;

  /** RC-1 : bouton Valider — référence pour désactiver/réactiver */
  private validateBtn: HTMLButtonElement | null = null;
  /** RC-1 : bouton Ignorer — référence pour désactiver/réactiver */
  private ignoreBtn: HTMLButtonElement | null = null;

  /** Écoute le clic extérieur pour fermer le popover */
  private handleOutsideClick: (e: MouseEvent) => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.handleOutsideClick = (e: MouseEvent) => {
      if (this.popoverEl && !this.popoverEl.contains(e.target as Node)) {
        this.close();
      }
    };
  }

  /**
   * Ouvre le popover pour une arête de relation inférée donnée.
   *
   * @param link - L'arête inférée cliquée
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param apiClient - Client API pour les requêtes POST/DELETE
   * @param onAction - Callback après action réussie
   */
  open(
    link: InferredRelationForceLink,
    canvasX: number,
    canvasY: number,
    apiClient: RelinkiaApiClient,
    onAction: InferredRelationActionCallback
  ): void {
    this.close(); // Fermer le popover précédent si existant

    this.currentLink = link;
    this.apiClient = apiClient;
    this.onAction = onAction;

    this.popoverEl = this.buildPopover(link);
    this.container.appendChild(this.popoverEl);
    this.positionPopover(canvasX, canvasY);

    // Écouter les clics extérieurs (setTimeout pour éviter fermeture immédiate)
    setTimeout(() => {
      document.addEventListener('click', this.handleOutsideClick);
    }, 0);
  }

  /** Ferme et détruit le popover. */
  close(): void {
    document.removeEventListener('click', this.handleOutsideClick);
    this.popoverEl?.remove();
    this.popoverEl = null;
    this.currentLink = null;
    this.apiClient = null;
    this.onAction = null;
    // RC-1 : nullifier les refs boutons pour éviter les fuites
    this.validateBtn = null;
    this.ignoreBtn = null;
  }

  /** Détruit le popover — appelé depuis onClose de GraphView. */
  destroy(): void {
    this.close();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private buildPopover(link: InferredRelationForceLink): HTMLElement {
    const el = document.createElement('div');
    el.className = 'relinkia-inferred-relation-popover';

    // En-tête
    el.appendChild(this.buildHeader(link));

    // Section info concepts
    el.appendChild(this.buildConceptSection(link));

    // Boutons d'action
    el.appendChild(this.buildActions(link));

    return el;
  }

  private buildHeader(_link: InferredRelationForceLink): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-inferred-relation-popover-header';

    const titleEl = document.createElement('p');
    titleEl.className = 'relinkia-inferred-relation-popover-title';
    titleEl.textContent = t('graph.inferred.title');

    header.appendChild(titleEl);
    return header;
  }

  private buildConceptSection(link: InferredRelationForceLink): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-inferred-relation-popover-concepts';

    const strengthPct = Math.round(link.strength * 100);

    const conceptsEl = document.createElement('p');
    conceptsEl.className = 'relinkia-inferred-relation-popover-concepts-label';
    conceptsEl.textContent = `${link.sourceConceptId} → ${link.targetConceptId}`;

    // IMP-018 : afficher le type de relation dans la langue de l'interface (TS-006 EPIC-OBS-006)
    const typeEl = document.createElement('p');
    typeEl.className = 'relinkia-inferred-relation-popover-type';
    const typeLabel = link.conceptRelationType
      ? conceptRelationTypeLabel(link.conceptRelationType)
      : t('graph.inferred.unknownType');
    typeEl.textContent = t('graph.inferred.type', { type: typeLabel });

    const strengthEl = document.createElement('p');
    strengthEl.className = 'relinkia-inferred-relation-popover-strength';
    strengthEl.textContent = t('graph.inferred.strength', { percent: strengthPct });

    section.appendChild(conceptsEl);
    section.appendChild(typeEl);
    section.appendChild(strengthEl);
    return section;
  }

  private buildActions(link: InferredRelationForceLink): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'relinkia-inferred-relation-popover-actions';

    // Bouton Valider
    const validateBtn = document.createElement('button');
    validateBtn.className = 'relinkia-inferred-relation-popover-validate-btn';
    validateBtn.textContent = t('common.validate');

    validateBtn.addEventListener('click', () => {
      this.handleAction(link, 'validated').catch(
        reportRejection('erreur validation relation inférée', true)
      );
    });

    // Bouton Ignorer
    const ignoreBtn = document.createElement('button');
    ignoreBtn.className = 'relinkia-inferred-relation-popover-ignore-btn';
    ignoreBtn.textContent = t('common.ignore');

    ignoreBtn.addEventListener('click', () => {
      this.handleAction(link, 'ignored').catch(
        reportRejection('erreur ignorer relation inférée', true)
      );
    });

    // RC-1 : sauvegarder les références pour désactiver/réactiver
    this.validateBtn = validateBtn;
    this.ignoreBtn = ignoreBtn;

    actions.appendChild(validateBtn);
    actions.appendChild(ignoreBtn);
    return actions;
  }

  private async handleAction(
    link: InferredRelationForceLink,
    action: 'validated' | 'ignored'
  ): Promise<void> {
    if (!this.apiClient || !this.currentLink) return;

    // RC-1 : désactiver les boutons immédiatement (synchrone, avant tout await)
    if (this.validateBtn) this.validateBtn.disabled = true;
    if (this.ignoreBtn) this.ignoreBtn.disabled = true;

    // RC-2 : capturer les références au moment du clic (avant l'await)
    // popoverEl permet de détecter si le popover a été fermé entre-temps
    const capturedPopoverEl = this.popoverEl;
    // onAction est capturé car close() le null-ifierait avant la réponse
    const capturedOnAction = this.onAction;

    try {
      if (action === 'validated') {
        await this.apiClient.post('graph/concept-lens/relations', {
          sourceConceptId: link.sourceConceptId,
          targetConceptId: link.targetConceptId,
        });
      } else {
        await this.apiClient.delete(
          `graph/concept-lens/relations?sourceConceptId=${encodeURIComponent(link.sourceConceptId)}&targetConceptId=${encodeURIComponent(link.targetConceptId)}`
        );
      }

      // RC-2 : vérifier si le popover est encore le même qu'au moment du clic
      if (this.popoverEl === capturedPopoverEl && this.popoverEl !== null) {
        // Popover encore ouvert : callback normal + fermeture
        capturedOnAction?.(action);
        this.close();
      } else {
        // Popover fermé avant la réponse : callback silencieux pour mettre à jour le graphe
        capturedOnAction?.(action);
      }
    } catch (error) {
      console.error(
        `Relinkia: erreur ${action} relation inférée ${link.sourceConceptId}→${link.targetConceptId}`,
        error
      );
      // RC-1 : réactiver les boutons uniquement si le popover est encore ouvert
      if (this.popoverEl !== null) {
        if (this.validateBtn) this.validateBtn.disabled = false;
        if (this.ignoreBtn) this.ignoreBtn.disabled = false;
      }
    }
  }

  private positionPopover(canvasX: number, canvasY: number): void {
    if (!this.popoverEl) return;

    const containerRect = this.container.getBoundingClientRect();
    const containerW = containerRect.width;
    const containerH = containerRect.height;

    let left = canvasX + 10;
    let top = canvasY + 10;

    const popoverW = 260;
    if (left + popoverW > containerW) {
      left = canvasX - popoverW - 10;
    }
    if (left < 0) left = 0;

    const popoverH = 180;
    if (top + popoverH > containerH) {
      top = canvasY - popoverH - 10;
    }
    if (top < 0) top = 0;

    // Position absolue + couche : règle CSS `.relinkia-graph-popover` (TS-001 EPIC-OBS-006)
    this.popoverEl.addClass('relinkia-graph-popover');
    this.popoverEl.setCssProps({
      '--rlk-popover-left': `${left}px`,
      '--rlk-popover-top': `${top}px`,
    });
  }
}
