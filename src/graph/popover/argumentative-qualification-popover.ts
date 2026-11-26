// Source: nouveau fichier — popover de validation des qualifications Toulmin
// Derniere synchronisation: 2026-03-12

import type { ArgumentativeForceLink } from '../renderers/renderer-types';
import type { ArgumentativeRole } from '../types/graph-types';
import type { RelinkiaApiClient } from '../../services/api-client';
import { getArgumentativeRoleLabel } from '../types/graph-types';
import { reportRejection } from '../../utils/report-rejection';
import { t } from '../../i18n';

/**
 * En-tête du popover : phrase complète par rôle (R1 US-002 EPIC-026), traduite au rendu
 * (TS-006 EPIC-OBS-006) — une phrase par rôle, l'ordre des mots variant selon la langue.
 */
function headerText(role: ArgumentativeRole, source: string, target: string): string {
  const params = { source, target };
  switch (role) {
    case 'supported_by':
      return t('graph.argument.header.supported_by', params);
    case 'warranted_by':
      return t('graph.argument.header.warranted_by', params);
    case 'rebutted_by':
      return t('graph.argument.header.rebutted_by', params);
    case 'qualified_by':
      return t('graph.argument.header.qualified_by', params);
    default:
      return t('graph.argument.header.default', params);
  }
}

/** Seuil de confiance au-delà duquel une confirmation est demandée pour la suppression */
const HIGH_CONFIDENCE_THRESHOLD = 0.8;

/** Callback appelé après une modification réussie */
export type QualificationSuccessCallback = (
  action: 'validated' | 'deleted',
  link: ArgumentativeForceLink
) => void;

/**
 * Popover de validation/correction des qualifications Toulmin.
 *
 * Composant vanilla TypeScript autonome.
 * S'ouvre sur clic d'une arête argumentative dans le graphe.
 *
 * @see US-002 EPIC-026 CA1 CA2 CA3 CA4 CA5
 */
export class ArgumentativeQualificationPopover {
  private popoverEl: HTMLElement | null = null;
  private container: HTMLElement;
  private currentLink: ArgumentativeForceLink | null = null;
  private selectedRole: ArgumentativeRole | null = null;
  private noRoleSelected = false;
  private apiClient: RelinkiaApiClient | null = null;
  private onSuccess: QualificationSuccessCallback | null = null;

  /**
   * Bouton "Confirmer" partagé entre buildRoleRadios et buildActions.
   * Créé une seule fois dans open() pour éviter la duplication (P3 fix).
   */
  private confirmBtnEl: HTMLButtonElement | null = null;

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
   * Ouvre le popover pour une arête argumentative donnée.
   *
   * @param link - L'arête argumentative cliquée
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param apiClient - Client API pour les requêtes PATCH/DELETE
   * @param onSuccess - Callback après modification réussie
   */
  open(
    link: ArgumentativeForceLink,
    canvasX: number,
    canvasY: number,
    apiClient: RelinkiaApiClient,
    onSuccess: QualificationSuccessCallback
  ): void {
    this.close(); // Fermer le popover précédent si existant

    this.currentLink = link;
    this.apiClient = apiClient;
    this.onSuccess = onSuccess;
    this.selectedRole = link.argumentRole;
    this.noRoleSelected = false;

    // Créer le bouton Confirmer une seule fois (partagé entre radios et actions)
    this.confirmBtnEl = this.buildConfirmButton(link);

    this.popoverEl = this.buildPopover(link);
    this.container.appendChild(this.popoverEl);

    // Positionner le popover près du clic
    this.positionPopover(canvasX, canvasY);

    // Écouter les clics extérieurs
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
    this.selectedRole = null;
    this.noRoleSelected = false;
    this.confirmBtnEl = null;
  }

  /** Détruit le popover (appelé depuis onClose de GraphView). */
  destroy(): void {
    this.close();
  }

  // ─── Private ─────────────────────────────────────────────────────────────────

  private buildPopover(link: ArgumentativeForceLink): HTMLElement {
    const el = document.createElement('div');
    el.className = 'relinkia-argument-popover';

    // En-tête : "Source est [conjugué] Target"
    el.appendChild(this.buildHeader(link));

    // Section qualification IA
    el.appendChild(this.buildAISection(link));

    // Extrait contextuel
    if (link.context) {
      el.appendChild(this.buildContextSection(link.context));
    }

    // Boutons radio des rôles (réutilise this.confirmBtnEl)
    el.appendChild(this.buildRoleRadios(link));

    // Boutons d'action (réutilise this.confirmBtnEl)
    el.appendChild(this.buildActions(link));

    return el;
  }

  private buildHeader(link: ArgumentativeForceLink): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-argument-popover-header';

    const role = link.argumentRole;
    // Note: les IDs source/target sont des noteIds — afficher un résumé
    const sourceShort = link.source.slice(0, 8) + '…';
    const targetShort = link.target.slice(0, 8) + '…';

    const titleEl = document.createElement('p');
    titleEl.className = 'relinkia-argument-popover-title';
    titleEl.textContent = headerText(role, sourceShort, targetShort);

    header.appendChild(titleEl);
    return header;
  }

  private buildAISection(link: ArgumentativeForceLink): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-argument-popover-ai-section';

    const role = link.argumentRole;
    const roleLabel = getArgumentativeRoleLabel(role, false);
    const confidence = Math.round(link.confidence * 100);
    const source =
      link.createdBy === 'user'
        ? t('graph.argument.validatedByYou')
        : t('graph.argument.aiDetected');

    const infoEl = document.createElement('p');
    infoEl.className = 'relinkia-argument-popover-ai-info';
    infoEl.textContent = t('graph.argument.aiInfo', { source, role: roleLabel, confidence });

    section.appendChild(infoEl);
    return section;
  }

  private buildContextSection(context: string): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-argument-popover-context';

    const quote = document.createElement('blockquote');
    quote.className = 'relinkia-argument-popover-quote';
    const truncated = context.length > 200 ? context.slice(0, 200) + '\u2026' : context;
    quote.textContent = t('common.quote', { text: truncated });

    section.appendChild(quote);
    return section;
  }

  /**
   * Construit les boutons radio de sélection du rôle.
   *
   * Utilise this.confirmBtnEl (créé dans open()) pour activer/désactiver
   * le bouton Confirmer selon la sélection — un seul bouton dans le DOM (P3 fix).
   *
   * Labels : libellés nominaux des rôles (getArgumentativeRoleLabel, clés i18n) conformément à R2 (P5 fix).
   */
  private buildRoleRadios(link: ArgumentativeForceLink): HTMLElement {
    const group = document.createElement('div');
    group.className = 'relinkia-argument-popover-roles';

    const roles: ArgumentativeRole[] = [
      'supported_by',
      'warranted_by',
      'rebutted_by',
      'qualified_by',
    ];

    for (const role of roles) {
      const label = document.createElement('label');
      label.className = 'relinkia-argument-popover-role-label';

      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'argumentRole';
      radio.value = role;
      radio.checked = link.argumentRole === role && !this.noRoleSelected;
      radio.className = 'relinkia-argument-popover-radio';

      radio.addEventListener('change', () => {
        if (radio.checked) {
          this.selectedRole = role;
          this.noRoleSelected = false;
          // Activer le bouton Confirmer partagé (P3 fix)
          if (this.confirmBtnEl) this.confirmBtnEl.disabled = false;
        }
      });

      const text = document.createElement('span');
      // R2 : labels nominaux des rôles, traduits (P5 fix ; TS-006 EPIC-OBS-006)
      text.textContent = getArgumentativeRoleLabel(role, false);

      label.appendChild(radio);
      label.appendChild(text);
      group.appendChild(label);
    }

    // Option "Aucun rôle" — CA4 (distinct de "Supprimer" CA5)
    const noRoleLabel = document.createElement('label');
    noRoleLabel.className = 'relinkia-argument-popover-role-label';

    const noRoleRadio = document.createElement('input');
    noRoleRadio.type = 'radio';
    noRoleRadio.name = 'argumentRole';
    noRoleRadio.value = 'none';
    noRoleRadio.className = 'relinkia-argument-popover-radio';

    noRoleRadio.addEventListener('change', () => {
      if (noRoleRadio.checked) {
        this.selectedRole = null;
        this.noRoleSelected = true;
        // Activer le bouton Confirmer partagé (P3 fix)
        if (this.confirmBtnEl) this.confirmBtnEl.disabled = false;
      }
    });

    const noRoleText = document.createElement('span');
    noRoleText.textContent = t('graph.argument.noRole');

    noRoleLabel.appendChild(noRoleRadio);
    noRoleLabel.appendChild(noRoleText);
    group.appendChild(noRoleLabel);

    return group;
  }

  private buildConfirmButton(link: ArgumentativeForceLink): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'relinkia-argument-popover-confirm-btn';
    btn.textContent = t('common.confirm');
    // A4 fix : activé dès l'ouverture — CA2 permet de confirmer sans changer le rôle
    btn.disabled = false;

    btn.addEventListener('click', () => {
      if (!this.apiClient || !this.currentLink) return;

      // "Aucun rôle" → DELETE
      if (this.noRoleSelected) {
        this.handleDelete(link).catch(reportRejection('erreur suppression qualification', true));
        return;
      }

      // Rôle sélectionné → PATCH
      if (this.selectedRole) {
        this.handleValidate(link, this.selectedRole).catch(
          reportRejection('erreur validation qualification', true)
        );
      }
    });

    return btn;
  }

  private buildActions(link: ArgumentativeForceLink): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'relinkia-argument-popover-actions';

    // Réutiliser le bouton Confirmer déjà créé dans open() (P3 fix)
    if (this.confirmBtnEl) {
      actions.appendChild(this.confirmBtnEl);
    }

    // Bouton "Supprimer la qualification" — CA5
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'relinkia-argument-popover-delete-btn';
    deleteBtn.textContent = t('graph.argument.delete');

    deleteBtn.addEventListener('click', () => {
      // Demander confirmation si confiance élevée
      if (link.confidence > HIGH_CONFIDENCE_THRESHOLD) {
        const confirmed = window.confirm(
          t('graph.argument.deleteConfirm', { confidence: Math.round(link.confidence * 100) })
        );
        if (!confirmed) return;
      }
      this.handleDelete(link).catch(reportRejection('erreur suppression qualification', true));
    });

    actions.appendChild(deleteBtn);
    return actions;
  }

  private async handleValidate(
    link: ArgumentativeForceLink,
    role: ArgumentativeRole
  ): Promise<void> {
    if (!this.apiClient) return;

    const relationId = (link as ArgumentativeForceLink & { id?: string }).id;
    if (!relationId) {
      console.error('Relinkia: argumentative link has no id for validation');
      return;
    }

    try {
      await this.apiClient.patch(`concepts/argument-relations/${relationId}`, {
        argumentRole: role,
      });

      this.onSuccess?.('validated', link);
      this.close();
    } catch (error) {
      console.error('Relinkia: erreur validation qualification', error);
    }
  }

  private async handleDelete(link: ArgumentativeForceLink): Promise<void> {
    if (!this.apiClient) return;

    const relationId = (link as ArgumentativeForceLink & { id?: string }).id;
    if (!relationId) {
      console.error('Relinkia: argumentative link has no id for deletion');
      return;
    }

    try {
      await this.apiClient.delete(`concepts/argument-relations/${relationId}`);
      this.onSuccess?.('deleted', link);
      this.close();
    } catch (error) {
      console.error('Relinkia: erreur suppression qualification', error);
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
    const popoverW = 280; // largeur estimée du popover
    if (left + popoverW > containerW) {
      left = canvasX - popoverW - 10;
    }
    if (left < 0) left = 0;

    const popoverH = 300; // hauteur estimée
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
