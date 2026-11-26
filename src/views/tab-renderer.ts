import type RelinkiaPlugin from '../main';
import type { RelinkiaApiClient } from '../services/api-client';
import type { NoteContextService } from '../services/note-context-service';
import type { WebSocketService } from '../services/websocket-service';

/**
 * Identifiant des onglets du panneau IA.
 * Exporté depuis tab-renderer pour être partagé par AIPanelView et les renderers.
 * EPIC-059 — TS-001 : 'decouvertes' retiré (vue indépendante ItemView)
 */
export type TabId = 'conversation' | 'reseau' | 'stimuler' | 'evolution' | 'scope';

/**
 * Contexte injecté dans chaque TabRenderer.
 * Évite d'exposer le plugin entier aux renderers — dépendances minimales.
 * EPIC-OBS-010 — TS-001
 */
export interface TabContext {
  plugin: RelinkiaPlugin;
  getApiClient(): RelinkiaApiClient | null;
  getNoteContextService(): NoteContextService | null;
  getCurrentNoteId(): string | undefined;
  getCurrentNoteTitle(): string;
  /** Décrémente le badge de l'onglet tabId après une action (CA4). */
  refreshBadge?(tabId: string): void;
  /**
   * Retourne le service WebSocket du plugin, ou null si non connecté.
   * Pattern cleanup obligatoire (SPIKE-097) : stocker le callback dans
   * `private handlers: (() => void)[] = []`, appeler
   * `this.handlers.forEach(fn => fn())` dans `destroy()`.
   */
  getWebSocketService(): WebSocketService | null;
  /**
   * Bascule vers l'onglet spécifié dans le panneau IA.
   * Utilisé pour naviguer programmatiquement (ex: Stimuler → Conversation).
   */
  setActiveTab(tabId: TabId): void;
  /**
   * Ouvre la vue Découvertes indépendante dans l'espace de travail Obsidian.
   * Remplace setActiveTab('decouvertes') supprimé dans EPIC-059/TS-001.
   * EPIC-059 — TS-001
   */
  openDecouvertesView(): void;
}

/**
 * Interface commune de tous les renderers d'onglet.
 * Chaque onglet implémente cette interface et est instancié par AIPanelView.
 * EPIC-OBS-010 — TS-001
 */
export interface TabRenderer {
  /** Rend l'onglet dans le conteneur fourni (appel initial). */
  render(container: HTMLElement): void;
  /** Met à jour le rendu suite à un changement de note ou d'état. */
  update(state?: unknown): void;
  /** Nettoie les ressources (event listeners, services, etc.). */
  destroy(): void;
}
