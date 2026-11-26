// Source: nouveau fichier — popover d'action sur les doublons sémantiques
// Pattern: bisociation-validation-popover.ts (même structure vanilla TS)
// @see US-002 EPIC-OBS-009

import type { DuplicateEdge } from '../types/graph-types';
import type { RelinkiaApiClient } from '../../services/api-client';
import type { NoteMappingService } from '../../services/note-mapping-service';
import type { App } from 'obsidian';
import { Notice } from 'obsidian';
import { reportRejection } from '../../utils/report-rejection';
import { t } from '../../i18n';

/** Callback appelé après une action réussie sur le doublon */
export type DuplicateActionCallback = (action: 'viewed' | 'ignored') => void;

/**
 * Popover d'action sur les doublons sémantiques (arêtes orange).
 *
 * Composant vanilla TypeScript autonome.
 * S'ouvre sur clic d'une arête duplicate dans le graphe.
 *
 * Actions disponibles :
 * - "Voir les deux notes" : ouvre les deux notes dans Obsidian
 * - "Ignorer" : appelle POST graph/duplicates/dismiss et retire l'arête
 *
 * Pattern identique à BisociationValidationPopover.
 *
 * @see US-002 EPIC-OBS-009
 */
export class DuplicateActionPopover {
  private popoverEl: HTMLElement | null = null;
  private container: HTMLElement;
  private currentEdge: DuplicateEdge | null = null;
  private apiClient: RelinkiaApiClient | null = null;
  private noteMapping: NoteMappingService | null = null;
  private app: App | null = null;
  private onAction: DuplicateActionCallback | null = null;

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
   * Ouvre le popover pour une arête duplicate donnée.
   *
   * @param edge - L'arête duplicate cliquée
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param apiClient - Client API pour les requêtes POST
   * @param noteMapping - Service de résolution noteId → vaultPath
   * @param app - Instance Obsidian App pour ouvrir les notes
   * @param onAction - Callback après action réussie
   */
  open(
    edge: DuplicateEdge,
    canvasX: number,
    canvasY: number,
    apiClient: RelinkiaApiClient,
    noteMapping: NoteMappingService,
    app: App,
    onAction: DuplicateActionCallback
  ): void {
    this.close(); // Fermer le popover précédent si existant

    this.currentEdge = edge;
    this.apiClient = apiClient;
    this.noteMapping = noteMapping;
    this.app = app;
    this.onAction = onAction;

    this.popoverEl = this.buildPopover(edge);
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
    this.currentEdge = null;
    this.apiClient = null;
    this.noteMapping = null;
    this.app = null;
    this.onAction = null;
  }

  /** Détruit le popover — appelé depuis onClose de GraphView. */
  destroy(): void {
    this.close();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private buildPopover(edge: DuplicateEdge): HTMLElement {
    const el = document.createElement('div');
    el.className = 'relinkia-duplicate-popover';

    // En-tête
    el.appendChild(this.buildHeader(edge));

    // Boutons d'action
    el.appendChild(this.buildActions(edge));

    return el;
  }

  private buildHeader(edge: DuplicateEdge): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-duplicate-popover-header';

    const titleEl = document.createElement('p');
    titleEl.className = 'relinkia-duplicate-popover-title';
    titleEl.textContent = t('graph.duplicate.title');

    const similarityEl = document.createElement('p');
    similarityEl.className = 'relinkia-duplicate-popover-similarity';
    const similarityPct = Math.round(edge.similarity * 100);
    similarityEl.textContent = t('graph.duplicate.similarity', { percent: similarityPct });

    header.appendChild(titleEl);
    header.appendChild(similarityEl);
    return header;
  }

  private buildActions(edge: DuplicateEdge): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'relinkia-duplicate-popover-actions';

    // Bouton "Voir les deux notes"
    const viewBtn = document.createElement('button');
    viewBtn.className = 'relinkia-duplicate-popover-view-btn';
    viewBtn.textContent = t('graph.duplicate.viewBoth');

    viewBtn.addEventListener('click', () => {
      this.handleViewBothNotes(edge);
    });

    // Bouton "Ignorer"
    const ignoreBtn = document.createElement('button');
    ignoreBtn.className = 'relinkia-duplicate-popover-ignore-btn';
    ignoreBtn.textContent = t('common.ignore');

    ignoreBtn.addEventListener('click', () => {
      this.handleIgnore(edge).catch(reportRejection('erreur dismiss doublon'));
    });

    actions.appendChild(viewBtn);
    actions.appendChild(ignoreBtn);
    return actions;
  }

  private handleViewBothNotes(edge: DuplicateEdge): void {
    if (!this.app || !this.noteMapping) return;

    const path1 = this.noteMapping.getByNoteId(edge.source);
    const path2 = this.noteMapping.getByNoteId(edge.target);

    if (path1) {
      void this.app.workspace.openLinkText(path1, '', false);
    }
    if (path2) {
      void this.app.workspace.openLinkText(path2, '', true); // true = split view
    }

    this.onAction?.('viewed');
    this.close();
  }

  private async handleIgnore(edge: DuplicateEdge): Promise<void> {
    if (!this.apiClient) return;

    try {
      await this.apiClient.post('graph/duplicates/dismiss', {
        noteAId: edge.source,
        noteBId: edge.target,
        score: edge.similarity,
      });
      this.onAction?.('ignored');
      this.close();
    } catch (error) {
      console.error(`Relinkia: erreur dismiss doublon ${edge.duplicatePairId}`, error);
      new Notice(t('graph.duplicate.ignoreFailed'));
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

    const popoverH = 160;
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
