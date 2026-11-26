import { Notice } from 'obsidian';
import type { RelinkiaApiClient } from './api-client';
import { ApiError } from './api-error';
import type { NoteMappingApi } from '../types/note-mapping';
import type {
  VaultChange,
  VaultChangeListener,
  VaultDeletion,
  VaultRename,
} from '../types/vault-watcher';
import type { SyncBatchRequestDto, SyncBatchResponseDto, SyncNotePayload } from '../types/sync';
import type {
  SyncServiceConfig,
  SyncStatus,
  SyncStatusListener,
  PersistedSyncQueue,
} from '../types/sync-service';
import { t } from '../i18n';
import { reportRejection } from '../utils/report-rejection';

const DEFAULT_MAX_BATCH_SIZE = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_MAX_RETRIES = 3;
const PERSIST_DEBOUNCE_MS = 300;
const MAX_CONSECUTIVE_ERRORS = 5;

/**
 * Orchestre la synchronisation incrémentale des notes vers l'API Relinkia.
 *
 * Pipeline : VaultWatcher.onChange → queue en mémoire → batch (20 notes / 5s)
 *   → POST /api/import/sync → mise à jour NoteMapping.
 *
 * En mode hors-ligne, les batches échoués sont réinjectés dans la queue,
 * persistés dans data.json, et re-synchronisés à la reconnexion.
 *
 * Implémente VaultChangeListener pour recevoir les événements du VaultWatcher.
 */
export class SyncService implements Pick<
  VaultChangeListener,
  'onChange' | 'onDelete' | 'onRename'
> {
  private queue: VaultChange[] = [];
  private deletedPaths = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;
  private statusListeners = new Set<SyncStatusListener>();
  private running = false;
  private paused = false;
  private offlineNotified = false;
  private consecutiveErrors = 0;
  private persistTimeout: ReturnType<typeof setTimeout> | null = null;

  private readonly maxBatchSize: number;
  private readonly flushIntervalMs: number;
  private readonly maxRetries: number;
  private readonly readFile: ((vaultPath: string) => Promise<string>) | null;
  private readonly getExcludedFolders: () => string[];
  private readonly getAutoSyncEnabled: () => boolean;
  private readonly persistQueue: ((queue: PersistedSyncQueue) => Promise<void>) | null;

  constructor(
    private readonly apiClient: RelinkiaApiClient,
    private readonly noteMapping: NoteMappingApi,
    config?: SyncServiceConfig
  ) {
    this.maxBatchSize = config?.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.flushIntervalMs = config?.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.maxRetries = config?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.readFile = config?.readFile ?? null;
    this.getExcludedFolders = config?.getExcludedFolders ?? (() => []);
    this.getAutoSyncEnabled = config?.getAutoSyncEnabled ?? (() => true);
    this.persistQueue = config?.persistQueue ?? null;
  }

  /**
   * Démarre le service. Vérifie autoSyncEnabled avant de démarrer les listeners vault.
   * Si autoSyncEnabled est false, le service reste arrêté (running = false).
   */
  start(): void {
    if (!this.getAutoSyncEnabled()) return;
    this.running = true;
  }

  /**
   * Arrête le service et tente un flush final des changements en queue.
   * Persiste les items restants si le flush échoue.
   * Retourne une Promise pour permettre l'attente du flush.
   */
  async stop(): Promise<void> {
    this.running = false;
    this.clearFlushTimer();
    this.clearPersistTimer();

    // Flush final — tenter d'envoyer les notes restantes
    if ((this.queue.length > 0 || this.deletedPaths.size > 0) && !this.syncing) {
      await this.flushQueue();
    }

    // Persister les items restants (si le flush a échoué)
    if (this.queue.length > 0 || this.deletedPaths.size > 0) {
      await this.doPersist();
    }
  }

  /**
   * Enregistre un listener pour les changements de statut.
   * Sera utilisé par US-004 (status bar).
   */
  onStatusChange(listener: SyncStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /**
   * Callback pour le VaultWatcherService.
   * Appelé quand un fichier .md est créé ou modifié avec du contenu réellement changé.
   */
  onChange(change: VaultChange): void {
    if (!this.running) return;

    // Dédupliquer : si le même fichier est déjà en queue, remplacer (CA3)
    const existingIndex = this.queue.findIndex((c) => c.vaultPath === change.vaultPath);
    if (existingIndex !== -1) {
      this.queue[existingIndex] = change;
    } else {
      this.queue.push(change);
    }

    // Persister la queue
    this.schedulePersist();

    // Si en pause → pas de flush (queue s'accumule)
    if (this.paused) return;

    // CA1 — Sync désactivée : accumuler en queue + notifier le status bar
    if (!this.getAutoSyncEnabled()) {
      this.emitStatus('disabled');
      return;
    }

    // Si le batch est plein → flush immédiat
    if (this.queue.length >= this.maxBatchSize) {
      this.clearFlushTimer();
      this.flushQueue().catch(reportRejection('flush de la file de synchronisation (lot plein)'));
      return;
    }

    // Sinon, démarrer/reset le timer
    this.scheduleFlush();
  }

  /**
   * Callback pour les suppressions de fichiers.
   * Accumule le chemin dans deletedPaths pour le prochain batch.
   * Ignore les fichiers non synchronisés (pas dans le mapping).
   */
  onDelete(deletion: VaultDeletion): void {
    if (!this.running) return;

    const entry = this.noteMapping.getByPath(deletion.vaultPath);
    if (!entry) return; // Fichier jamais synchronisé — rien à faire (CA2)

    // Retirer le fichier de la queue de modifications s'il y est (D4)
    const changeIndex = this.queue.findIndex((c) => c.vaultPath === deletion.vaultPath);
    if (changeIndex !== -1) {
      this.queue.splice(changeIndex, 1);
    }

    this.deletedPaths.add(deletion.vaultPath);
    this.noteMapping.delete(deletion.vaultPath);

    this.schedulePersist();
    if (!this.paused) this.scheduleFlush();
  }

  /**
   * Callback pour les renommages/déplacements de fichiers.
   * Si le nouveau chemin est dans un dossier exclu → traiter comme une suppression (CA5).
   * Sinon → mettre à jour le mapping local, ajouter l'ancien path dans deletedPaths,
   * et relire le contenu pour re-sync avec le nouveau path.
   */
  onRename(rename: VaultRename): void {
    if (!this.running) return;

    const entry = this.noteMapping.getByPath(rename.oldPath);
    if (!entry) return; // Fichier jamais synchronisé — rien à faire

    // Annuler tout change en queue sur l'ancien path
    const changeIndex = this.queue.findIndex((c) => c.vaultPath === rename.oldPath);
    if (changeIndex !== -1) {
      this.queue.splice(changeIndex, 1);
    }

    // Vérifier si le nouveau chemin est dans un dossier exclu (CA5)
    if (this.isExcludedPath(rename.newPath)) {
      this.deletedPaths.add(rename.oldPath);
      this.noteMapping.delete(rename.oldPath);
      if (!this.paused) this.scheduleFlush();
      return;
    }

    // Mise à jour du mapping local
    this.noteMapping.rename(rename.oldPath, rename.newPath);

    // L'ancien path doit être supprimé côté serveur
    this.deletedPaths.add(rename.oldPath);

    // Relire le contenu et injecter comme un changement normal
    if (this.readFile) {
      this.readFile(rename.newPath)
        .then((content) => {
          if (!this.running) return;
          this.onChange({
            vaultPath: rename.newPath,
            content,
            hash: entry.lastSyncHash, // Le contenu n'a pas changé — même hash
            modifiedAt: new Date().toISOString(),
          });
        })
        .catch(reportRejection('relecture de la note renommée pour synchronisation'));
    }
  }

  /**
   * Restaure la queue depuis une sauvegarde persistée (data.json).
   * Appelé au chargement du plugin pour récupérer les notes en attente (CA4).
   * La déduplication existante (onChange) est réutilisée pour chaque item.
   */
  restore(persisted: PersistedSyncQueue): void {
    for (const item of persisted.queue) {
      this.onChange({
        vaultPath: item.vaultPath,
        content: item.content,
        hash: item.hash,
        modifiedAt: item.modifiedAt,
      });
    }

    for (const path of persisted.deletedPaths) {
      this.deletedPaths.add(path);
    }

    if (persisted.queue.length > 0 || persisted.deletedPaths.length > 0) {
      console.warn(
        `[Relinkia:Sync] Restored ${persisted.queue.length} note(s) and ${persisted.deletedPaths.length} deletion(s) from persistence`
      );
      this.schedulePersist();
    }
  }

  /**
   * Force un flush immédiat silencieux. Utilisé quand on a besoin du mapping
   * immédiatement (ex: chargement initial du contexte).
   */
  flushNow(): void {
    if (!this.running) return;
    if (this.pendingCount === 0) return;
    this.clearFlushTimer();
    this.flushQueue().catch(reportRejection('flush immédiat de la file de synchronisation'));
  }

  /**
   * Force un flush immédiat. Utilisé quand la reconnexion est détectée (CA2).
   * Remet le flag offlineNotified à false et affiche une notification de reconnexion.
   */
  triggerFlush(): void {
    if (!this.running) return;
    if (this.pendingCount === 0) return;

    this.offlineNotified = false;

    const count = this.pendingCount;
    new Notice(t('sync.notice.reconnected', { count }));

    this.clearFlushTimer();
    this.flushQueue().catch(
      reportRejection('flush de la file de synchronisation à la reconnexion')
    );
  }

  /**
   * Déclenche un flush immédiat de la queue (sans notification).
   * Utilisé par le bouton "Synchroniser maintenant" du settings tab (US-001)
   * et la commande palette.
   */
  syncNow(): void {
    if (!this.running) return;
    if (this.pendingCount === 0) return;
    this.clearFlushTimer();
    this.flushQueue().catch(reportRejection('synchronisation manuelle', true));
  }

  /**
   * Suspend les flushes automatiques sans vider la queue en mémoire.
   * Appelé par ImportService avant l'import initial pour éviter les conflits de queue.
   * Les changements continuent d'être acceptés dans la queue mais ne sont pas envoyés.
   */
  pause(): void {
    this.paused = true;
    this.clearFlushTimer();
    this.clearPersistTimer();
  }

  /**
   * Reprend les flushes automatiques après un pause().
   * Si la queue contient des items, un flush est planifié immédiatement.
   */
  resume(): void {
    this.paused = false;
    if (this.queue.length > 0 || this.deletedPaths.size > 0) {
      this.scheduleFlush();
    }
  }

  /**
   * Retourne le nombre de notes en attente dans la queue.
   */
  get pendingCount(): number {
    return this.queue.length + this.deletedPaths.size;
  }

  // --- Privé ---

  private isExcludedPath(path: string): boolean {
    if (path.startsWith('.obsidian/') || path === '.obsidian') return true;

    const excludedFolders = this.getExcludedFolders();
    for (const folder of excludedFolders) {
      const normalized = folder.endsWith('/') ? folder : `${folder}/`;
      if (path.startsWith(normalized)) return true;
    }

    return false;
  }

  private scheduleFlush(): void {
    if (this.paused) return; // En pause — ne pas déclencher de flush
    if (!this.getAutoSyncEnabled()) return; // CA8 — sync désactivée par l'utilisateur
    if (this.flushTimer !== null) return; // Timer déjà actif
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushQueue().catch(reportRejection('flush planifié de la file de synchronisation'));
    }, this.flushIntervalMs);
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private async flushQueue(): Promise<void> {
    if (
      (this.queue.length === 0 && this.deletedPaths.size === 0) ||
      this.syncing ||
      this.paused ||
      !this.getAutoSyncEnabled()
    )
      return;

    // Prendre le batch courant et vider la queue
    const batch = this.queue.splice(0, this.maxBatchSize);

    // Sauvegarder les deletedPaths AVANT buildPayload (qui les vide)
    const batchDeletedPaths = Array.from(this.deletedPaths);

    this.syncing = true;
    this.emitStatus('syncing');
    console.warn(`[Relinkia:Sync] Flushing batch of ${batch.length} note(s)…`);

    try {
      const response = await this.sendBatchWithRetry(batch);
      this.processResponse(batch, response);
      this.consecutiveErrors = 0; // CA7 — reset du compteur après un succès
      this.emitStatus('idle');
      this.offlineNotified = false;
      console.warn(
        `[Relinkia:Sync] Batch synced: ${response.created} created, ${response.updated} updated, ${response.unchanged} unchanged, ${response.errors} errors`
      );

      // Persister l'état de la queue (qui peut encore avoir des items)
      this.schedulePersist();
    } catch (error) {
      // Re-queue les items du batch échoué (CA1 — ne jamais perdre de modifications)
      this.queue.unshift(...batch);

      // Restaurer les deletedPaths (buildPayload les avait vidés)
      for (const path of batchDeletedPaths) {
        this.deletedPaths.add(path);
      }

      const message = error instanceof Error ? error.message : 'Sync failed';
      this.emitStatus('offline', message);
      console.error(`[Relinkia:Sync] Offline — ${this.pendingCount} note(s) in queue: ${message}`);

      // Session expirée : notification dédiée, arrêt immédiat des tentatives
      if (error instanceof ApiError && error.isUnauthorized) {
        if (!this.offlineNotified) {
          new Notice(t('sync.notice.sessionExpired'), 10000);
          this.offlineNotified = true;
        }
      } else {
        // CA7 — Compteur d'erreurs consécutives : alerte après MAX_CONSECUTIVE_ERRORS échecs
        this.consecutiveErrors++;
        if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          new Notice(t('sync.notice.consecutiveErrors', { max: MAX_CONSECUTIVE_ERRORS }));
          this.consecutiveErrors = 0; // Reset pour éviter le spam de notifications
        }

        // Notification unique par session de déconnexion (CA5)
        if (!this.offlineNotified) {
          new Notice(t('sync.notice.offline'));
          this.offlineNotified = true;
        }
      }

      // Persister la queue pour survie au redémarrage (CA4)
      this.schedulePersist();
    } finally {
      this.syncing = false;

      // Si des changements se sont accumulés pendant la sync → reflush
      // MAIS seulement si on n'est PAS en mode offline (éviter boucle infinie)
      if (
        (this.queue.length > 0 || this.deletedPaths.size > 0) &&
        this.running &&
        !this.offlineNotified
      ) {
        this.scheduleFlush();
      }
    }
  }

  private async sendBatchWithRetry(batch: VaultChange[]): Promise<SyncBatchResponseDto> {
    const payload = this.buildPayload(batch);

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        return await this.apiClient.post<SyncBatchResponseDto>('/import/sync', payload);
      } catch (error) {
        // Ne pas retenter sur 401 — token déjà effacé par onUnauthorized, retry inutile
        if (error instanceof ApiError && error.isUnauthorized) throw error;

        const isLastAttempt = attempt === this.maxRetries - 1;
        if (isLastAttempt) throw error;

        // Backoff exponentiel : 1s, 2s, 4s
        const delay = Math.min(1000 * Math.pow(2, attempt), 8000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }

    // Ne devrait jamais arriver mais TypeScript l'exige
    throw new Error('Max retries exceeded');
  }

  private buildPayload(batch: VaultChange[]): SyncBatchRequestDto {
    const notes: SyncNotePayload[] = batch.map((change) => ({
      vaultPath: change.vaultPath,
      title: this.extractTitle(change),
      content: change.content,
      frontmatter: this.extractFrontmatter(change.content),
      hash: change.hash,
      modifiedAt: change.modifiedAt,
    }));

    // Extraire et vider les deletedPaths accumulés
    const deletedPaths = Array.from(this.deletedPaths);
    this.deletedPaths.clear();

    return {
      notes,
      ...(deletedPaths.length > 0 && { deletedPaths }),
    };
  }

  /**
   * Met à jour le NoteMappingService après une sync réussie.
   */
  private processResponse(batch: VaultChange[], response: SyncBatchResponseDto): void {
    for (const result of response.results) {
      if (
        result.status === 'created' ||
        result.status === 'updated' ||
        result.status === 'unchanged'
      ) {
        // Trouver le change correspondant pour le hash
        const change = batch.find((c) => c.vaultPath === result.vaultPath);
        if (change) {
          this.noteMapping.set(result.vaultPath, {
            noteId: result.noteId,
            lastSyncHash: change.hash,
            lastSyncAt: new Date().toISOString(),
          });
        }
      }
    }
  }

  /**
   * Extrait le titre depuis le contenu Markdown.
   * Priorité : heading H1 → nom de fichier (basename sans extension).
   */
  private extractTitle(change: VaultChange): string {
    // Chercher un heading H1 dans le contenu (après le frontmatter éventuel)
    const contentWithoutFrontmatter = this.removeFrontmatter(change.content);
    const h1Match = contentWithoutFrontmatter.match(/^#\s+(.+)$/m);
    if (h1Match) {
      return h1Match[1].trim();
    }

    // Fallback : basename du fichier sans extension
    const basename = change.vaultPath.split('/').pop() ?? change.vaultPath;
    return basename.replace(/\.md$/, '');
  }

  /**
   * Extrait le frontmatter YAML du contenu Markdown.
   * Retourne un objet avec les paires clé/valeur simples.
   */
  private extractFrontmatter(content: string): Record<string, unknown> | undefined {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match) return undefined;

    const yaml = match[1];
    const result: Record<string, unknown> = {};

    for (const line of yaml.split('\n')) {
      const kvMatch = line.match(/^(\w[\w-]*)\s*:\s*(.+)$/);
      if (!kvMatch) continue;

      const key = kvMatch[1];
      let value: unknown = kvMatch[2].trim();

      // Détection basique des tableaux inline [a, b, c]
      if (typeof value === 'string' && value.startsWith('[') && value.endsWith(']')) {
        value = value
          .slice(1, -1)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }

      result[key] = value;
    }

    return Object.keys(result).length > 0 ? result : undefined;
  }

  private removeFrontmatter(content: string): string {
    return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  }

  private emitStatus(status: SyncStatus, error?: string): void {
    const event = {
      status,
      pendingCount: this.queue.length,
      ...(error !== undefined && { lastError: error }),
    };
    for (const listener of this.statusListeners) {
      listener(event);
    }
  }

  private schedulePersist(): void {
    if (!this.persistQueue) return;
    if (this.persistTimeout !== null) {
      clearTimeout(this.persistTimeout);
    }
    this.persistTimeout = setTimeout(() => {
      this.persistTimeout = null;
      this.doPersist().catch(reportRejection('persistance de la file de synchronisation'));
    }, PERSIST_DEBOUNCE_MS);
  }

  private clearPersistTimer(): void {
    if (this.persistTimeout !== null) {
      clearTimeout(this.persistTimeout);
      this.persistTimeout = null;
    }
  }

  private async doPersist(): Promise<void> {
    if (!this.persistQueue) return;
    const data: PersistedSyncQueue = {
      queue: this.queue.map((c) => ({
        vaultPath: c.vaultPath,
        content: c.content,
        hash: c.hash,
        modifiedAt: c.modifiedAt,
      })),
      deletedPaths: Array.from(this.deletedPaths),
    };
    await this.persistQueue(data);
  }
}
