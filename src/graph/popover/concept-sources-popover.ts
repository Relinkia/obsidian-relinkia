// Source: nouveau fichier — popover des notes-sources d'un concept en lentille Concepts
// Pattern: duplicate-action-popover.ts (même structure vanilla TS + navigation Obsidian)
// @see US-007 EPIC-OBS-009

import type { ForceGraphNode } from '../renderers/renderer-types';
import type { NoteMappingService } from '../../services/note-mapping-service';
import type { App } from 'obsidian';
import { t } from '../../i18n';

/**
 * Note-source d'un concept : ID de la note + label affiché.
 * Construit depuis les arêtes `concept_mention` du graphe.
 */
export interface ConceptSourceNote {
  noteId: string;
  label: string;
}

/**
 * Popover listant les notes-sources d'un concept en lentille Concepts.
 *
 * S'ouvre au clic sur un nœud concept. Chaque note-source est cliquable
 * et ouvre la note correspondante dans Obsidian via `app.workspace.openLinkText()`.
 *
 * Composant vanilla TypeScript autonome.
 * Pattern identique à DuplicateActionPopover.
 *
 * @see US-007 EPIC-OBS-009
 */
export class ConceptSourcesPopover {
  private popoverEl: HTMLElement | null = null;
  private container: HTMLElement;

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
   * Ouvre le popover pour un nœud concept donné.
   *
   * @param conceptNode - Le nœud concept cliqué
   * @param sourceNotes - Liste des notes-sources du concept
   * @param canvasX - Position X du clic (coordonnées canvas)
   * @param canvasY - Position Y du clic (coordonnées canvas)
   * @param app - Instance Obsidian App pour ouvrir les notes
   * @param noteMapping - Service de résolution noteId → vaultPath
   */
  open(
    conceptNode: ForceGraphNode,
    sourceNotes: ConceptSourceNote[],
    canvasX: number,
    canvasY: number,
    app: App,
    noteMapping: NoteMappingService
  ): void {
    this.close(); // Fermer le popover précédent si existant

    this.popoverEl = this.buildPopover(conceptNode, sourceNotes, app, noteMapping);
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
  }

  /** Détruit le popover — appelé depuis onClose de GraphView. */
  destroy(): void {
    this.close();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private buildPopover(
    conceptNode: ForceGraphNode,
    sourceNotes: ConceptSourceNote[],
    app: App,
    noteMapping: NoteMappingService
  ): HTMLElement {
    const el = document.createElement('div');
    el.className = 'relinkia-concept-sources-popover';

    // En-tête
    el.appendChild(this.buildHeader(conceptNode));

    // Liste des notes-sources (ou message vide)
    el.appendChild(this.buildNotesList(sourceNotes, app, noteMapping));

    return el;
  }

  private buildHeader(conceptNode: ForceGraphNode): HTMLElement {
    const header = document.createElement('div');
    header.className = 'relinkia-concept-sources-popover-header';

    const titleEl = document.createElement('p');
    titleEl.className = 'relinkia-concept-sources-popover-title';
    titleEl.textContent = t('graph.conceptSources.title', { concept: conceptNode.label });

    header.appendChild(titleEl);
    return header;
  }

  private buildNotesList(
    sourceNotes: ConceptSourceNote[],
    app: App,
    noteMapping: NoteMappingService
  ): HTMLElement {
    const section = document.createElement('div');
    section.className = 'relinkia-concept-sources-popover-notes';

    if (sourceNotes.length === 0) {
      const emptyEl = document.createElement('p');
      emptyEl.className = 'relinkia-concept-sources-popover-empty';
      emptyEl.textContent = t('graph.conceptSources.empty');
      section.appendChild(emptyEl);
      return section;
    }

    for (const note of sourceNotes) {
      const vaultPath = noteMapping.getByNoteId(note.noteId);

      const linkEl = document.createElement('button');
      linkEl.className = 'relinkia-concept-sources-popover-note-link';
      linkEl.textContent = note.label;

      if (vaultPath) {
        linkEl.addEventListener('click', () => {
          void app.workspace.openLinkText(vaultPath, '', false);
          this.close();
        });
      } else {
        // Note non trouvée dans le vault — désactiver le lien
        linkEl.disabled = true;
        linkEl.classList.add('relinkia-concept-sources-popover-note-link--disabled');
      }

      section.appendChild(linkEl);
    }

    return section;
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
