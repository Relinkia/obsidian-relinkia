import type { Plugin, TAbstractFile, TFile } from 'obsidian';
import type { NoteMappingApi } from '../types/note-mapping';
import type { VaultChange, VaultChangeListener, VaultWatcherConfig } from '../types/vault-watcher';
import type { FileResolverService } from './file-resolver-service';
import { reportRejection } from '../utils/report-rejection';

const DEFAULT_DEBOUNCE_MS = 500;

/**
 * Écoute les événements du vault Obsidian et détecte les vrais changements
 * de contenu sur les fichiers Markdown.
 *
 * Pipeline : vault.on() → FileResolverService.isFileEligible() → debounce par fichier
 *   → hash SHA-256 → compare avec lastSyncHash → émet si changé.
 */
export class VaultWatcherService {
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private listener: VaultChangeListener | null = null;
  private running = false;
  private readonly debounceMs: number;

  constructor(
    private readonly plugin: Plugin,
    private readonly noteMapping: NoteMappingApi,
    private readonly fileResolver: FileResolverService,
    config?: VaultWatcherConfig
  ) {
    this.debounceMs = config?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  /**
   * Démarre l'écoute des événements vault.
   * Les listeners sont enregistrés via registerEvent() pour le cleanup automatique.
   */
  start(listener: VaultChangeListener): void {
    if (this.running) return;
    this.listener = listener;
    this.running = true;

    this.plugin.registerEvent(
      this.plugin.app.vault.on('create', (file) => {
        this.handleFileEvent(file, 'create');
      })
    );

    this.plugin.registerEvent(
      this.plugin.app.vault.on('modify', (file) => {
        this.handleFileEvent(file, 'modify');
      })
    );

    this.plugin.registerEvent(
      this.plugin.app.vault.on('delete', (file) => {
        this.handleDelete(file);
      })
    );

    this.plugin.registerEvent(
      this.plugin.app.vault.on('rename', (file, oldPath) => {
        this.handleRename(file, oldPath);
      })
    );
  }

  /**
   * Arrête l'écoute et nettoie les timers de debounce.
   * Note : les listeners sont nettoyés automatiquement par registerEvent()
   * au unload du plugin. Cette méthode nettoie les timers internes.
   */
  stop(): void {
    this.running = false;
    this.listener = null;
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
  }

  private handleFileEvent(file: TAbstractFile, _type: 'create' | 'modify'): void {
    if (!this.running || !this.listener) return;
    if (!this.fileResolver.isFileEligible(file)) return;

    const path = file.path;

    // Debounce par fichier : annule le timer précédent si le fichier est modifié à nouveau
    const existingTimer = this.debounceTimers.get(path);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }

    this.debounceTimers.set(
      path,
      setTimeout(() => {
        this.debounceTimers.delete(path);
        this.processChange(file as TFile).catch(
          reportRejection('détection de modification de la note')
        );
      }, this.debounceMs)
    );
  }

  private handleDelete(file: TAbstractFile): void {
    if (!this.running || !this.listener) return;
    if (!this.isMarkdownFile(file.path)) return;

    // Annuler tout debounce en cours pour ce fichier
    const existingTimer = this.debounceTimers.get(file.path);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      this.debounceTimers.delete(file.path);
    }

    this.listener.onDelete({ vaultPath: file.path });
  }

  private handleRename(file: TAbstractFile, oldPath: string): void {
    if (!this.running || !this.listener) return;
    if (!this.isMarkdownFile(file.path)) return;

    // Annuler tout debounce en cours sur l'ancien chemin
    const existingTimer = this.debounceTimers.get(oldPath);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      this.debounceTimers.delete(oldPath);
    }

    this.listener.onRename({ oldPath, newPath: file.path });
  }

  private async processChange(file: TFile): Promise<void> {
    if (!this.running || !this.listener) return;

    const content = await this.plugin.app.vault.read(file);
    const hash = await this.computeHash(content);

    // Comparer avec le dernier hash synchronisé
    const existingEntry = this.noteMapping.getByPath(file.path);
    if (existingEntry !== null && existingEntry.lastSyncHash === hash) {
      console.warn(`[Relinkia:Watcher] Skipped (unchanged): ${file.path}`);
      return;
    }

    const change: VaultChange = {
      vaultPath: file.path,
      content,
      hash,
      modifiedAt: new Date(file.stat.mtime).toISOString(),
    };

    console.warn(
      `[Relinkia:Watcher] Change detected: ${change.vaultPath} (hash=${change.hash.slice(0, 8)}…)`
    );
    this.listener.onChange(change);
  }

  private isMarkdownFile(path: string): boolean {
    return path.endsWith('.md');
  }

  /**
   * Calcule le hash SHA-256 hex d'un contenu texte.
   * Utilise crypto.subtle natif (disponible dans Electron/Chromium).
   */
  private async computeHash(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const buffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(buffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
}
