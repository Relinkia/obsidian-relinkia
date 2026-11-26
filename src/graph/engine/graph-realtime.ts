// Source: nouveau fichier — US-008 (EPIC-OBS-005)
// Derniere synchronisation: 2026-03-08

import type { WebSocketService } from '../../services/websocket-service';
import type { ConceptExtractionCompletedPayload, ConceptMergedPayload } from '../../types/realtime';
import type { GraphNode } from '../types/graph-types';
import type { ForceGraphNode } from '../renderers/renderer-types';
import { reportRejection } from '../../utils/report-rejection';

/** Duree du fade-in des nouveaux noeuds (ms) */
export const FADE_IN_DURATION_MS = 300;

/** Debounce entre evenements WebSocket et rechargement (ms) */
export const WS_RELOAD_DEBOUNCE_MS = 500;

/** Callback appele apres debounce quand le graphe doit se recharger */
export type RealtimeReloadCallback = () => Promise<void>;

export class GraphRealtimeHandler {
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private animationTimers: Map<string, number> = new Map();
  private previousNodeIds: Set<string> = new Set();

  private onExtracted: (data: ConceptExtractionCompletedPayload) => void;
  private onMerged: (data: ConceptMergedPayload) => void;

  constructor(
    private wsService: WebSocketService,
    private onReload: RealtimeReloadCallback
  ) {
    this.onExtracted = (data) => this.handleExtracted(data);
    this.onMerged = () => this.scheduleReload();
  }

  /** S'abonner aux evenements WebSocket */
  subscribe(): void {
    this.wsService.on('concepts:extracted', this.onExtracted);
    this.wsService.on('concepts:merged', this.onMerged);
  }

  /** Se desabonner des evenements WebSocket */
  unsubscribe(): void {
    this.wsService.off('concepts:extracted', this.onExtracted);
    this.wsService.off('concepts:merged', this.onMerged);
    this.clearDebounce();
    this.clearAllAnimations();
  }

  /**
   * Capture l'etat actuel des noeuds (appeler apres chaque chargement/filtrage).
   * Permet de detecter les nouveaux noeuds au prochain rechargement.
   */
  snapshotNodeIds(nodes: GraphNode[]): void {
    this.previousNodeIds = new Set(nodes.map((n) => n.id));
  }

  /**
   * Apres un rechargement, marque les nouveaux noeuds avec _isNew et lance le fade-in.
   * Retourne les IDs des nouveaux noeuds.
   */
  markNewNodes(forceNodes: ForceGraphNode[]): string[] {
    const newIds: string[] = [];
    for (const node of forceNodes) {
      if (!this.previousNodeIds.has(node.id)) {
        newIds.push(node.id);
        node['_isNew'] = true;
        node['_appearanceProgress'] = 0;
      }
    }
    return newIds;
  }

  /**
   * Anime le fade-in des nouveaux noeuds.
   * Appeler apres markNewNodes() avec les IDs retournes.
   */
  animateFadeIn(
    newNodeIds: string[],
    getNode: (id: string) => ForceGraphNode | undefined,
    requestRedraw: () => void
  ): void {
    for (const id of newNodeIds) {
      const startTime = performance.now();

      const animate = (now: number) => {
        const node = getNode(id);
        if (!node) return;

        const elapsed = now - startTime;
        const progress = Math.min(elapsed / FADE_IN_DURATION_MS, 1);
        node['_appearanceProgress'] = progress;

        if (progress >= 1) {
          // Animation terminee
          node['_isNew'] = false;
          node['_appearanceProgress'] = 1;
          this.animationTimers.delete(id);
        } else {
          const rafId = requestAnimationFrame(animate);
          this.animationTimers.set(id, rafId);
        }

        requestRedraw();
      };

      const rafId = requestAnimationFrame(animate);
      this.animationTimers.set(id, rafId);
    }
  }

  /** Libere les ressources */
  destroy(): void {
    this.unsubscribe();
    this.previousNodeIds.clear();
  }

  // ─── Private ───────────────────────────────────────────────

  private handleExtracted(data: ConceptExtractionCompletedPayload): void {
    // Ne recharger que si des concepts ont ete crees ou matches
    if (data.createdCount > 0 || data.matchedCount > 0) {
      this.scheduleReload();
    }
  }

  private scheduleReload(): void {
    this.clearDebounce();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.onReload().catch(reportRejection('erreur rechargement graphe temps réel'));
    }, WS_RELOAD_DEBOUNCE_MS);
  }

  private clearDebounce(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearAllAnimations(): void {
    for (const rafId of this.animationTimers.values()) {
      cancelAnimationFrame(rafId);
    }
    this.animationTimers.clear();
  }
}
