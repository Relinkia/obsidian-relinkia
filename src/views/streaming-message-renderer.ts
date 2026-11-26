import { Component, MarkdownRenderer } from 'obsidian';
import type { App } from 'obsidian';

/** Configuration du rendu incrémental */
const RENDER_DEBOUNCE_MS = 150;
const RENDER_MAX_WAIT_MS = 500;

/**
 * Gere le rendu d'un message assistant en streaming.
 * Rendu Markdown incremental pendant le streaming, finalisation a la fin.
 */
export class StreamingMessageRenderer {
  private contentEl: HTMLElement;
  private rawText = '';
  private component: Component;
  private finalized = false;

  // Timers pour le rendu incrémental
  private renderDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private renderMaxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRenderedText = '';
  private isRendering = false;

  constructor(
    contentEl: HTMLElement,
    private app: App
  ) {
    this.contentEl = contentEl;
    this.contentEl.addClass('relinkia-chat-streaming');
    this.component = new Component();
    this.component.load();
  }

  /** Ajoute un delta au texte et déclenche le rendu incrémental. */
  appendDelta(delta: string): void {
    if (this.finalized) return;
    this.rawText += delta;
    this.scheduleRender();
  }

  /**
   * Planifie le rendu markdown avec debounce intelligent.
   * - Re-rend immédiatement si fin de ligne/paragraphe
   * - Sinon debounce 150ms
   * - Force le rendu après 500ms max sans rendu
   */
  private scheduleRender(): void {
    // Annuler le debounce précédent
    if (this.renderDebounceTimer) {
      clearTimeout(this.renderDebounceTimer);
      this.renderDebounceTimer = null;
    }

    // Détecter les points de pause naturels (fin de ligne, double saut)
    const endsWithNewline = this.rawText.endsWith('\n');
    const endsWithDoubleNewline = this.rawText.endsWith('\n\n');

    // Rendu immédiat sur fin de paragraphe, sinon debounce
    const delay = endsWithDoubleNewline ? 0 : endsWithNewline ? 50 : RENDER_DEBOUNCE_MS;

    this.renderDebounceTimer = setTimeout(() => {
      this.renderDebounceTimer = null;
      void this.doIncrementalRender();
    }, delay);

    // Timer de sécurité : forcer le rendu après max wait
    if (!this.renderMaxWaitTimer) {
      this.renderMaxWaitTimer = setTimeout(() => {
        this.renderMaxWaitTimer = null;
        if (this.renderDebounceTimer) {
          clearTimeout(this.renderDebounceTimer);
          this.renderDebounceTimer = null;
        }
        void this.doIncrementalRender();
      }, RENDER_MAX_WAIT_MS);
    }
  }

  /** Effectue le rendu markdown incrémental. */
  private async doIncrementalRender(): Promise<void> {
    if (this.finalized || this.isRendering) return;
    if (this.rawText === this.lastRenderedText) return;

    this.isRendering = true;
    const textToRender = this.rawText;

    // Réinitialiser le timer max wait
    if (this.renderMaxWaitTimer) {
      clearTimeout(this.renderMaxWaitTimer);
      this.renderMaxWaitTimer = null;
    }

    try {
      // Sauvegarder la position de scroll
      const scrollParent = this.findScrollParent();
      const wasAtBottom = scrollParent
        ? scrollParent.scrollTop + scrollParent.clientHeight >= scrollParent.scrollHeight - 10
        : false;

      // Vider et re-rendre
      this.contentEl.empty();
      if (textToRender.length > 0) {
        await MarkdownRenderer.render(this.app, textToRender, this.contentEl, '', this.component);
      }

      this.lastRenderedText = textToRender;

      // Restaurer le scroll si on était en bas
      if (wasAtBottom && scrollParent) {
        scrollParent.scrollTop = scrollParent.scrollHeight;
      }
    } finally {
      this.isRendering = false;
    }

    // Si du texte a été ajouté pendant le rendu, re-planifier
    if (this.rawText !== textToRender && !this.finalized) {
      this.scheduleRender();
    }
  }

  /** Trouve le parent scrollable. */
  private findScrollParent(): HTMLElement | null {
    let el: HTMLElement | null = this.contentEl;
    while (el) {
      if (el.classList.contains('relinkia-chat-messages')) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  /** Remplace le texte brut par le rendu Markdown final. */
  async finalize(): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;

    // Annuler les timers en cours
    if (this.renderDebounceTimer) {
      clearTimeout(this.renderDebounceTimer);
      this.renderDebounceTimer = null;
    }
    if (this.renderMaxWaitTimer) {
      clearTimeout(this.renderMaxWaitTimer);
      this.renderMaxWaitTimer = null;
    }

    // Attendre si un rendu est en cours
    while (this.isRendering) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    // Rendu final si nécessaire
    if (this.rawText !== this.lastRenderedText) {
      this.contentEl.empty();
      if (this.rawText.length > 0) {
        await MarkdownRenderer.render(this.app, this.rawText, this.contentEl, '', this.component);
      }
    }

    this.contentEl.removeClass('relinkia-chat-streaming');
    this.contentEl.addClass('relinkia-chat-rendered');
  }

  /** Retourne le texte brut accumule. */
  getText(): string {
    return this.rawText;
  }

  /** Retourne true si le renderer a ete finalise. */
  isFinalized(): boolean {
    return this.finalized;
  }

  /** Nettoie le Component et les timers. */
  destroy(): void {
    if (this.renderDebounceTimer) {
      clearTimeout(this.renderDebounceTimer);
      this.renderDebounceTimer = null;
    }
    if (this.renderMaxWaitTimer) {
      clearTimeout(this.renderMaxWaitTimer);
      this.renderMaxWaitTimer = null;
    }
    this.component.unload();
  }
}
