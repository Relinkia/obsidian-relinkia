import type { Plugin } from 'obsidian';
import type { NoteMapping, NoteMappingEntry, NoteMappingApi } from '../types/note-mapping';
import { isNoteMapping, toPersistedPluginData } from '../types/persisted-data';
import type { PersistedPluginData } from '../types/persisted-data';
import { reportRejection } from '../utils/report-rejection';

const SAVE_DEBOUNCE_MS = 300;

export type MappingSetListener = (vaultPath: string, entry: NoteMappingEntry) => void;
export type DataWriter = (fn: (data: Record<string, unknown>) => void) => Promise<void>;

export class NoteMappingService implements NoteMappingApi {
  private mapping: NoteMapping = {};
  private saveTimeout: ReturnType<typeof setTimeout> | null = null;
  private plugin: Plugin;
  private dataWriter: DataWriter | null = null;
  private setListeners = new Set<MappingSetListener>();

  constructor(plugin: Plugin) {
    this.plugin = plugin;
  }

  /** Injecte l'écrivain sérialisé pour éviter les race conditions sur data.json */
  setDataWriter(writer: DataWriter): void {
    this.dataWriter = writer;
  }

  /**
   * Charge le mapping depuis data.json.
   * Doit être appelé une seule fois au démarrage du plugin.
   */
  async load(): Promise<void> {
    const data = toPersistedPluginData(await this.plugin.loadData());
    this.mapping = isNoteMapping(data?.noteMapping) ? data.noteMapping : {};
  }

  getByPath(vaultPath: string): NoteMappingEntry | null {
    return this.mapping[vaultPath] ?? null;
  }

  getByNoteId(noteId: string): string | null {
    for (const [path, entry] of Object.entries(this.mapping)) {
      if (entry.noteId === noteId) {
        return path;
      }
    }
    return null;
  }

  set(vaultPath: string, entry: NoteMappingEntry): void {
    this.mapping[vaultPath] = { ...entry };
    this.scheduleSave();
    for (const listener of this.setListeners) {
      listener(vaultPath, entry);
    }
  }

  onSet(listener: MappingSetListener): () => void {
    this.setListeners.add(listener);
    return () => this.setListeners.delete(listener);
  }

  rename(oldPath: string, newPath: string): void {
    const entry = this.mapping[oldPath];
    if (!entry) return;
    this.mapping[newPath] = entry;
    delete this.mapping[oldPath];
    this.scheduleSave();
  }

  delete(vaultPath: string): void {
    if (!(vaultPath in this.mapping)) return;
    delete this.mapping[vaultPath];
    this.scheduleSave();
  }

  cleanOrphans(existingPaths: Set<string>): number {
    let cleaned = 0;
    for (const path of Object.keys(this.mapping)) {
      if (!existingPaths.has(path)) {
        delete this.mapping[path];
        cleaned++;
      }
    }
    if (cleaned > 0) {
      this.scheduleSave();
    }
    return cleaned;
  }

  get size(): number {
    return Object.keys(this.mapping).length;
  }

  entries(): ReadonlyArray<[string, NoteMappingEntry]> {
    return Object.entries(this.mapping);
  }

  /**
   * Force une sauvegarde immédiate (utile avant unload).
   */
  async flush(): Promise<void> {
    if (this.saveTimeout !== null) {
      clearTimeout(this.saveTimeout);
      this.saveTimeout = null;
    }
    await this.persist();
  }

  private scheduleSave(): void {
    if (this.saveTimeout !== null) {
      clearTimeout(this.saveTimeout);
    }
    this.saveTimeout = setTimeout(() => {
      this.saveTimeout = null;
      this.persist().catch(reportRejection('sauvegarde du mapping des notes'));
    }, SAVE_DEBOUNCE_MS);
  }

  private async persist(): Promise<void> {
    if (this.dataWriter) {
      await this.dataWriter((data) => {
        data.noteMapping = this.mapping;
      });
    } else {
      const data: PersistedPluginData = toPersistedPluginData(await this.plugin.loadData()) ?? {};
      data.noteMapping = this.mapping;
      await this.plugin.saveData(data);
    }
  }
}
