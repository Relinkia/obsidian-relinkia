import { Notice } from 'obsidian';
import { t } from '../i18n';
import type RelinkiaPlugin from '../main';
import type { StatusBarService } from './status-bar-service';
import type { WebSocketService } from './websocket-service';
import type { OnboardingProgressPayload, ImportFinalizedPayload } from '../types/realtime';
import type { LatestImportResponse } from './settings-api.service';

/**
 * État observable de la progression IA.
 * - idle : pas de traitement en cours
 * - processing : traitement en cours (events onboarding:progress)
 * - finalized : traitement terminé (event import:finalized)
 *
 * @see IMP-023
 */
export type AiProgressState =
  | { phase: 'idle' }
  | {
      phase: 'processing';
      indexed: number;
      total: number;
      percent: number;
      etaSeconds: number | null;
    }
  | { phase: 'finalized'; payload: ImportFinalizedPayload };

/**
 * Coordonne les indicateurs de progression IA dans le plugin Obsidian.
 *
 * - Écoute `onboarding:progress` → met à jour la status bar "Relinkia ⏳ X/Y"
 * - Écoute `import:finalized`   → montre une Notice ✅ + persiste les métriques
 * - Expose l'état courant via onStateChange() pour le settings tab (IMP-023)
 * - Fournit `fetchLatestImportFromServer()` pour le settings tab
 * - Timeout 10 min anti-blocage : si `import:finalized` n'arrive pas, efface la status bar
 *
 * @see IMP-011
 * @see IMP-023
 */
export class ImportProgressService {
  /** true si le mode AI processing a été activé dans cette session */
  private aiProgressActive = false;
  private unsubscribers: Array<() => void> = [];
  /** Timeout anti-blocage — efface la status bar si import:finalized n'arrive pas dans 10 min */
  private aiProgressTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly AI_PROGRESS_TIMEOUT_MS = 10 * 60 * 1000; // 10 min

  // IMP-023 : état observable pour le settings tab
  private currentState: AiProgressState = { phase: 'idle' };
  private listeners = new Set<(state: AiProgressState) => void>();

  constructor(private readonly plugin: RelinkiaPlugin) {}

  /**
   * Retourne l'état courant (lecture synchrone pour initialisation).
   * @see IMP-023
   */
  getState(): AiProgressState {
    return this.currentState;
  }

  /**
   * S'abonner aux changements d'état. Retourne une fonction de désabonnement.
   * @see IMP-023
   */
  onStateChange(listener: (state: AiProgressState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) {
      listener(this.currentState);
    }
  }

  /**
   * Démarre le suivi : subscribe aux événements WebSocket.
   * Idempotent — appelé à chaque reconnexion.
   */
  start(wsService: WebSocketService, statusBar: StatusBarService): void {
    this.stop(); // nettoyer les subs précédents

    const onProgress = (payload: OnboardingProgressPayload) => {
      if (payload.total === 0) return;
      this.aiProgressActive = true;
      statusBar.setAiProcessingProgress(payload.indexed, payload.total);

      // IMP-023 : mettre à jour l'état observable
      this.currentState = {
        phase: 'processing',
        indexed: payload.indexed,
        total: payload.total,
        percent: payload.percent,
        etaSeconds: payload.etaSeconds,
      };
      this.notifyListeners();

      // Reset timeout anti-blocage à chaque progression
      if (this.aiProgressTimeout !== null) clearTimeout(this.aiProgressTimeout);
      this.aiProgressTimeout = setTimeout(() => {
        statusBar.clearAiProcessingProgress();
        this.aiProgressActive = false;
        this.currentState = { phase: 'idle' };
        this.notifyListeners();
        this.aiProgressTimeout = null;
      }, this.AI_PROGRESS_TIMEOUT_MS);
    };

    const onFinalized = (payload: ImportFinalizedPayload) => {
      if (this.aiProgressTimeout !== null) {
        clearTimeout(this.aiProgressTimeout);
        this.aiProgressTimeout = null;
      }
      statusBar.clearAiProcessingProgress();
      this.aiProgressActive = false;

      // IMP-023 : mettre à jour l'état observable
      this.currentState = { phase: 'finalized', payload };
      this.notifyListeners();

      // Comportement IMP-011 inchangé : Notice (CA-7)
      if (payload.status !== 'failed') {
        const parts: string[] = [t('import.notice.notesReady', { count: payload.notesIndexed })];
        if (payload.connectionsFound > 0)
          parts.push(t('import.notice.connections', { count: payload.connectionsFound }));
        if (payload.conceptsExtracted > 0)
          parts.push(t('import.notice.concepts', { count: payload.conceptsExtracted }));
        new Notice(t('import.notice.done', { summary: parts.join(', ') }));
      } else {
        new Notice(t('import.notice.failed'));
      }

      // CA2 (US-001 EPIC-066) — Mode progressif S3 : notifier l'utilisateur si import >1000 notes
      if (payload.notesIndexed > 1000) {
        new Notice(t('import.notice.progressive'));
      }

      // Persister dans les settings pour le settings tab
      void this.persistLastImportStatus(payload);
    };

    wsService.on('onboarding:progress', onProgress);
    wsService.on('import:finalized', onFinalized);

    this.unsubscribers.push(
      () => wsService.off('onboarding:progress', onProgress),
      () => wsService.off('import:finalized', onFinalized)
    );
  }

  /**
   * Arrête le suivi et se désinscrit des événements WebSocket.
   */
  stop(): void {
    if (this.aiProgressTimeout !== null) {
      clearTimeout(this.aiProgressTimeout);
      this.aiProgressTimeout = null;
    }
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  /**
   * Récupère le dernier import depuis le serveur.
   * Appelé depuis le settings tab pour afficher des données fraîches
   * en cas de première installation (settings locaux vides).
   */
  async fetchLatestImportFromServer(): Promise<LatestImportResponse | null> {
    if (!this.plugin.settingsApiService) return null;
    try {
      return await this.plugin.settingsApiService.getLatestImport();
    } catch {
      return null;
    }
  }

  private async persistLastImportStatus(payload: ImportFinalizedPayload): Promise<void> {
    this.plugin.settings.lastImportAiStatus = payload.status;
    this.plugin.settings.lastImportAiNotesIndexed = payload.notesIndexed;
    this.plugin.settings.lastImportAiConnections = payload.connectionsFound;
    this.plugin.settings.lastImportAiConcepts = payload.conceptsExtracted;
    this.plugin.settings.lastImportAiDurationSec = payload.durationSec;
    this.plugin.settings.lastImportAiDate = new Date().toISOString(); // IMP-023
    await this.plugin.saveSettings();
  }
}
