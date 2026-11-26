import type { TFile } from 'obsidian';
import type { RelinkiaApiClient } from './api-client';
import type { FileResolverService } from './file-resolver-service';
import type { SyncService } from './sync-service';
import type { NoteMappingApi } from '../types/note-mapping';
import type { SyncBatchRequestDto, SyncBatchResponseDto, SyncNotePayload } from '../types/sync';
import type {
  ImportProgressEvent,
  ImportProgressListener,
  ImportServiceConfig,
} from '../types/import-service';
import { ApiError } from './api-error';

const DEFAULT_BATCH_SIZE = 50;

/**
 * Orchestre l'import initial et incrémental du vault vers l'API Relinkia.
 *
 * Pipeline : scan FileResolverService → batches de 50 → POST /api/import/sync
 *   → mise à jour noteMapping + persistance après chaque batch réussi.
 *
 * Suspend SyncService pendant l'import pour éviter les conflits de queue.
 * Émet des événements de progression consommés par les modals (US-002, US-003, US-004).
 */
export class ImportService {
  private cancelled = false;
  private importing = false;
  private progressListeners = new Set<ImportProgressListener>();

  private readonly batchSize: number;
  private readonly readFile: (file: TFile) => Promise<string>;
  private readonly saveSettings: ImportServiceConfig['saveSettings'];
  private readonly persistNoteMapping: ImportServiceConfig['persistNoteMapping'];

  constructor(
    private readonly apiClient: RelinkiaApiClient,
    private readonly fileResolver: FileResolverService,
    private readonly noteMapping: NoteMappingApi,
    private readonly syncService: SyncService | null,
    config: ImportServiceConfig
  ) {
    this.batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE;
    this.readFile = config.readFile;
    this.saveSettings = config.saveSettings;
    this.persistNoteMapping = config.persistNoteMapping;
  }

  /**
   * Enregistre un listener de progression. Retourne un unsubscribe.
   * Utilisé par ImportProgressModal et ImportEndModal.
   */
  onProgress(listener: ImportProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /**
   * Retourne true si un import est actuellement en cours dans cette session.
   * Utilisé par ImportProgressModal pour prévenir les double-démarrages (CA3).
   */
  get isRunning(): boolean {
    return this.importing;
  }

  /**
   * Démarre l'import initial complet : tous les fichiers éligibles sont envoyés.
   * Le backend déduplique par hash (retourne 'unchanged' si identique).
   *
   * Séquence :
   * 1. Suspend SyncService (pause)
   * 2. Marque importInProgress = true + importExpectedTotal = N
   * 3. Envoie par batches de 50 — met à jour noteMapping + persiste après chaque batch réussi
   * 4. Marque importInProgress = false, lastImportDate, lastImportCount
   * 5. Reprend SyncService (resume)
   */
  async startImport(): Promise<void> {
    this.cancelled = false;
    this.importing = true;
    this.syncService?.pause();

    const files = this.fileResolver.getEligibleFiles();
    const total = files.length;
    await this.saveSettings({ importInProgress: true, importExpectedTotal: total });

    const importSessionId = crypto.randomUUID();
    const { processed, errors, unauthorizedAbort } = await this.runBatches(
      files,
      total,
      importSessionId
    );

    if (unauthorizedAbort) {
      await this.saveSettings({ importInProgress: false });
      this.emit({ type: 'unauthorized', processed, total, errors });
    } else if (!this.cancelled) {
      if (processed > 0) {
        await this.saveSettings({
          importInProgress: false,
          lastImportDate: new Date().toISOString(),
          lastImportCount: processed,
        });
      } else {
        await this.saveSettings({ importInProgress: false });
      }
      this.emit({ type: 'completed', processed, total, errors });
    } else {
      await this.saveSettings({ importInProgress: false });
      this.emit({ type: 'cancelled', processed, total, errors });
    }

    this.importing = false;
    this.syncService?.resume();
  }

  /**
   * Reprend un import interrompu ou lance un import incrémental.
   * Seuls les fichiers absents du noteMapping ou dont le hash a changé sont envoyés.
   *
   * Appelé automatiquement au démarrage si importInProgress === true.
   */
  async resumeImport(): Promise<void> {
    this.cancelled = false;
    this.importing = true;
    this.syncService?.pause();

    const files = await this.fileResolver.getModifiedFilesSinceLastSync();
    const total = files.length;
    await this.saveSettings({ importInProgress: true, importExpectedTotal: total });

    const importSessionId = crypto.randomUUID();
    const { processed, errors, unauthorizedAbort } = await this.runBatches(
      files,
      total,
      importSessionId
    );

    if (unauthorizedAbort) {
      await this.saveSettings({ importInProgress: false });
      this.emit({ type: 'unauthorized', processed, total, errors });
    } else if (!this.cancelled) {
      if (processed > 0) {
        await this.saveSettings({
          importInProgress: false,
          lastImportDate: new Date().toISOString(),
          lastImportCount: processed,
        });
      } else {
        await this.saveSettings({ importInProgress: false });
      }
      this.emit({ type: 'completed', processed, total, errors });
    } else {
      await this.saveSettings({ importInProgress: false });
      this.emit({ type: 'cancelled', processed, total, errors });
    }

    this.importing = false;
    this.syncService?.resume();
  }

  /**
   * Annule l'import en cours.
   * Le batch en cours se termine avant l'arrêt effectif.
   * SyncService est repris par la méthode appelante après détection du flag.
   */
  cancelImport(): void {
    this.cancelled = true;
  }

  // --- Privé ---

  /**
   * Exécute les batches séquentiellement. Vérifie le flag `cancelled` avant chaque batch.
   * Retourne le nombre total de fichiers traités, d'erreurs, et un flag d'arrêt sur 401.
   *
   * En cas d'erreur d'authentification (401), l'import s'arrête immédiatement :
   * les batches suivants échoueraient de toute façon (token effacé par onUnauthorized).
   */
  private async runBatches(
    files: TFile[],
    total: number,
    importSessionId: string
  ): Promise<{ processed: number; errors: number; unauthorizedAbort: boolean }> {
    let processed = 0;
    let errors = 0;
    const totalBatches = Math.ceil(files.length / this.batchSize);

    for (let i = 0; i < files.length; i += this.batchSize) {
      if (this.cancelled) break;

      const batchFiles = files.slice(i, i + this.batchSize);
      const batchIndex = Math.floor(i / this.batchSize);
      const isLastBatch = batchIndex === totalBatches - 1;

      let notes: SyncNotePayload[];
      try {
        notes = await this.buildNotesPayload(batchFiles);
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Failed to read batch';
        errors += batchFiles.length;
        this.emit({ type: 'error', processed, total, errors, batchIndex, errorMessage: msg });
        continue;
      }

      const payload: SyncBatchRequestDto = { notes, importSessionId, isLastBatch };
      try {
        const response = await this.apiClient.post<SyncBatchResponseDto>('/import/sync', payload);
        this.processResponse(notes, response);
        await this.persistNoteMapping();
        processed += batchFiles.length;
        this.emit({ type: 'batch_sent', processed, total, errors, batchIndex });
      } catch (e) {
        // Auth failure : arrêt immédiat — les batches suivants échoueraient tous (token null)
        if (e instanceof ApiError && e.isUnauthorized) {
          errors += batchFiles.length;
          return { processed, errors, unauthorizedAbort: true };
        }
        const msg = e instanceof Error ? e.message : 'Batch sync failed';
        errors += batchFiles.length;
        this.emit({ type: 'error', processed, total, errors, batchIndex, errorMessage: msg });
      }
    }

    return { processed, errors, unauthorizedAbort: false };
  }

  /**
   * Lit le contenu de chaque fichier, calcule le hash et construit le payload du batch.
   * NOTE : computeHash, extractTitle, extractFrontmatter sont dupliqués de SyncService —
   * factorisation dans utils/hash.ts = dette technique future.
   */
  private async buildNotesPayload(files: TFile[]): Promise<SyncNotePayload[]> {
    const notes: SyncNotePayload[] = [];
    for (const file of files) {
      const content = await this.readFile(file);
      const hash = await this.computeHash(content);
      notes.push({
        vaultPath: file.path,
        title: this.extractTitle(file.path, content),
        content,
        frontmatter: this.extractFrontmatter(content),
        hash,
        modifiedAt: new Date(file.stat.mtime).toISOString(),
      });
    }
    return notes;
  }

  /**
   * Met à jour le noteMapping après une réponse réussie de l'API.
   * Seuls les statuts created/updated/unchanged donnent lieu à une entrée.
   */
  private processResponse(notes: SyncNotePayload[], response: SyncBatchResponseDto): void {
    for (const result of response.results) {
      if (
        result.status === 'created' ||
        result.status === 'updated' ||
        result.status === 'unchanged'
      ) {
        const note = notes.find((n) => n.vaultPath === result.vaultPath);
        if (note) {
          this.noteMapping.set(result.vaultPath, {
            noteId: result.noteId,
            lastSyncHash: note.hash,
            lastSyncAt: new Date().toISOString(),
          });
        }
      }
    }
  }

  private extractTitle(vaultPath: string, content: string): string {
    const contentWithoutFrontmatter = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const h1Match = contentWithoutFrontmatter.match(/^#\s+(.+)$/m);
    if (h1Match) return h1Match[1].trim();
    const basename = vaultPath.split('/').pop() ?? vaultPath;
    return basename.replace(/\.md$/, '');
  }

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

  private async computeHash(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const buffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(buffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  private emit(event: ImportProgressEvent): void {
    for (const listener of this.progressListeners) {
      listener(event);
    }
  }
}
