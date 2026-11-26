import { t } from '../i18n';
import type { SyncStatusEvent } from '../types/sync-service';
import type { NoteMappingApi } from '../types/note-mapping';

/**
 * Gère l'affichage de l'état de synchronisation dans la barre de statut Obsidian.
 *
 * Traduit les SyncStatusEvent en texte avec icône (textes : clés `statusBar.*`, TS-007 ;
 * les glyphes relèvent d'US-001) :
 *   - idle     → `statusBar.idle` (« Relinkia ✓ {n} notes », pluriel)
 *   - syncing  → `statusBar.syncing`
 *   - offline  → `statusBar.offline` ({n} en attente)
 *   - error    → `statusBar.error`
 *   - disabled → `statusBar.disabled` ({n} en attente)
 *
 * Mode import (CA2) : priorité maximale — `statusBar.import` (« Relinkia ↺ import : X/Y »).
 * Clic status bar import mode → rouvre ImportProgressModal (CA3).
 */
export class StatusBarService {
  private unsubscribe: (() => void) | null = null;
  private lastSyncEvent: SyncStatusEvent = { status: 'idle', pendingCount: 0 };
  private importMode: { processed: number; total: number } | null = null;
  private aiProcessingMode: { indexed: number; total: number } | null = null;

  constructor(
    private readonly statusBarEl: HTMLElement,
    private readonly noteMapping: NoteMappingApi
  ) {
    this.renderDisplay();
  }

  /**
   * Connecte le service aux événements du SyncService.
   * Doit être appelé après la création pour commencer à recevoir les mises à jour.
   */
  subscribe(onStatusChange: (listener: (event: SyncStatusEvent) => void) => () => void): void {
    this.unsubscribe = onStatusChange((event) => {
      this.lastSyncEvent = event;
      this.renderDisplay();
    });
  }

  /**
   * Active le mode import dans la status bar (CA2).
   * Affiche `statusBar.import` (X/Y) avec click handler pour rouvrir la modal (CA3).
   */
  setImportProgress(processed: number, total: number, onReopen: () => void): void {
    this.importMode = { processed, total };
    this.statusBarEl.onclick = () => onReopen();
    this.renderDisplay();
  }

  /**
   * Désactive le mode import — revient à l'affichage sync normal.
   */
  clearImportProgress(): void {
    this.importMode = null;
    this.statusBarEl.onclick = null;
    this.renderDisplay();
  }

  /**
   * Active le mode "traitement IA en arrière-plan" dans la status bar (IMP-011).
   * Affiche "Relinkia ⏳ X/Y" avec priorité sous le mode import.
   * IMP-023 : suppression du callback onReopen (plus de modale à rouvrir).
   */
  setAiProcessingProgress(indexed: number, total: number): void {
    this.aiProcessingMode = { indexed, total };
    this.renderDisplay();
  }

  /**
   * Désactive le mode traitement IA — revient à l'affichage sync normal.
   */
  clearAiProcessingProgress(): void {
    this.aiProcessingMode = null;
    this.renderDisplay();
  }

  /**
   * Force un rafraîchissement de l'affichage de la status bar (CA3).
   * Utilisé par RelinkiaSettingTab après le retrait d'entrées du noteMapping.
   */
  refresh(): void {
    this.renderDisplay();
  }

  /**
   * Déconnecte le service et supprime l'élément de la barre de statut.
   */
  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.statusBarEl.remove();
  }

  private renderDisplay(): void {
    // Priorité maximale : import en cours réduit (CA2)
    if (this.importMode) {
      const { processed, total } = this.importMode;
      this.statusBarEl.textContent = t('statusBar.import', { processed, total });
      return;
    }
    // Priorité 2 : traitement IA en arrière-plan (IMP-011)
    if (this.aiProcessingMode) {
      const { indexed, total } = this.aiProcessingMode;
      this.statusBarEl.textContent = t('statusBar.aiProcessing', { indexed, total });
      return;
    }
    const event = this.lastSyncEvent;
    switch (event.status) {
      case 'idle':
        this.statusBarEl.textContent = t('statusBar.idle', { count: this.noteMapping.size });
        break;
      case 'syncing':
        this.statusBarEl.textContent = t('statusBar.syncing');
        break;
      case 'offline':
        this.statusBarEl.textContent = t('statusBar.offline', { count: event.pendingCount });
        break;
      case 'error':
        this.statusBarEl.textContent = t('statusBar.error');
        break;
      case 'disabled':
        this.statusBarEl.textContent = t('statusBar.disabled', { count: event.pendingCount });
        break;
    }
  }
}
