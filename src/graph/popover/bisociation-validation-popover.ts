// Source: nouveau fichier — popover de validation/rejet des bisociations inter-domaines
// Pattern: argumentative-qualification-popover.ts (même structure vanilla TS)
// @see TS-006 EPIC-037

import type { BisociationForceLink } from '../renderers/renderer-types';
import type { RelinkiaApiClient } from '../../services/api-client';
import { reportRejection } from '../../utils/report-rejection';
import { t } from '../../i18n';

/** Callback appelé après une action réussie sur la bisociation */
export type BisociationSuccessCallback = (
  action: 'confirmed' | 'rejected',
  link: BisociationForceLink
) => void;

/**
 * Popover de validation/rejet des bisociations inter-domaines.
 *
 * Composant vanilla TypeScript autonome.
 * S'ouvre sur clic d'une arête bisociation dans le graphe.
 *
 * Pattern identique à ArgumentativeQualificationPopover :
 * - open() / close() / destroy()
 * - positionPopover(canvasX, canvasY)
 * - handleOutsideClick pour fermeture automatique
 *
 * @see TS-006 EPIC-037 CA6
 */
export class BisociationValidationPopover {
  private popoverEl: HTMLElement | null = null;
  private container: HTMLElement;
  private currentLink: BisociationForceLink | null = null;
  private apiClient: RelinkiaApiClient | null = null;
  private onSuccess: BisociationSuccessCallback | null = null;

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
   * Ouvre le popover pour une arête bisociation donnée.
   *
   * @param link - L'arête bisociation cliquée
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param apiClient - Client API pour les requêtes PATCH
   * @param onSuccess - Callback après action réussie
   */
  open(
    link: BisociationForceLink,
    canvasX: number,
    canvasY: number,
    apiClient: RelinkiaApiClient,
    onSuccess: BisociationSuccessCallback
  ): void {
    this.close(); // Fermer le popover précédent si existant

    this.currentLink = link;
    this.apiClient = apiClient;
    this.onSuccess = onSuccess;

    this.popoverEl = this.buildPopover(link);
    this.container.appendChild(this.popoverEl);

    this.positionPopover(canvasX, canvasY);

    // Écouter les clics extérieurs (setTimeout pour éviter de fermer immédiatement)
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
    this.onSuccess = null;
  }

  /** Détruit le popover — appelé depuis onClose de GraphView. */
  destroy(): void {
    this.close();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private buildPopover(link: BisociationForceLink): HTMLElement {
    const el = document.createElement('div');
    el.className = 'relinkia-bisociation-popover';

    // En-tête : rationale tronqué (max 120 chars)
    el.appendChild(this.buildHeader(link));

    // Info IA : score de confiance + statut
    el.appendChild(this.buildAISection(link));

    // Boutons d'action (Valider / Rejeter)
    el.appendChild(this.buildActions(link));

    return el;
  }

  private buildHeader(link: BisociationForceLink): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-bisociation-popover-header';

    const titleEl = document.createElement('p');
    titleEl.className = 'relinkia-bisociation-popover-title';

    // Rationale déjà tronqué à 120 chars par BisociationService.toEdge()
    const MAX_DISPLAY = 120;
    const displayRationale =
      link.rationale.length > MAX_DISPLAY
        ? link.rationale.slice(0, MAX_DISPLAY) + '\u2026'
        : link.rationale;
    titleEl.textContent = displayRationale;

    header.appendChild(titleEl);
    return header;
  }

  private buildAISection(link: BisociationForceLink): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-bisociation-popover-ai-section';

    const confidence = Math.round(link.bisociationConfidence * 100);

    const infoEl = document.createElement('p');
    infoEl.className = 'relinkia-bisociation-popover-ai-info';
    infoEl.textContent = t('graph.bisociation.info', { confidence });

    section.appendChild(infoEl);
    return section;
  }

  private buildActions(link: BisociationForceLink): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'relinkia-bisociation-popover-actions';

    // Bouton Valider
    const validateBtn = document.createElement('button');
    validateBtn.className = 'relinkia-bisociation-popover-validate-btn';
    validateBtn.textContent = t('common.validate');

    validateBtn.addEventListener('click', () => {
      this.handleAction(link, 'confirmed').catch(
        reportRejection('erreur validation bisociation', true)
      );
    });

    // Bouton Rejeter
    const rejectBtn = document.createElement('button');
    rejectBtn.className = 'relinkia-bisociation-popover-reject-btn';
    rejectBtn.textContent = t('common.dismiss');

    rejectBtn.addEventListener('click', () => {
      this.handleAction(link, 'rejected').catch(reportRejection('erreur rejet bisociation', true));
    });

    actions.appendChild(validateBtn);
    actions.appendChild(rejectBtn);
    return actions;
  }

  private async handleAction(
    link: BisociationForceLink,
    status: 'confirmed' | 'rejected'
  ): Promise<void> {
    if (!this.apiClient || !this.currentLink) return;

    const bisociationId = link.bisociationId;
    if (!bisociationId) {
      console.error('Relinkia: bisociation link has no bisociationId');
      return;
    }

    try {
      await this.apiClient.patch(`graph/bisociations/${bisociationId}`, { status });

      this.onSuccess?.(status, link);
      this.close();
    } catch (error) {
      // Gestion erreur API : log, ne pas fermer le popover
      console.error(`Relinkia: erreur ${status} bisociation ${bisociationId}`, error);
    }
  }

  private positionPopover(canvasX: number, canvasY: number): void {
    if (!this.popoverEl) return;

    const containerRect = this.container.getBoundingClientRect();
    const containerW = containerRect.width;
    const containerH = containerRect.height;

    // Position initiale : à droite et au-dessous du clic
    let left = canvasX + 10;
    let top = canvasY + 10;

    // Clamp pour rester dans le container
    const popoverW = 280;
    if (left + popoverW > containerW) {
      left = canvasX - popoverW - 10;
    }
    if (left < 0) left = 0;

    const popoverH = 200;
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
