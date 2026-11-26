/** Entrée du mapping pour une note synchronisée */
export interface NoteMappingEntry {
  /** Identifiant de la note côté Relinkia */
  noteId: string;
  /** Hash du dernier contenu synchronisé (SHA-256 hex) */
  lastSyncHash: string;
  /** Timestamp ISO de la dernière synchronisation réussie */
  lastSyncAt: string;
}

/** Dictionnaire de mapping : clé = chemin vault relatif */
export type NoteMapping = Record<string, NoteMappingEntry>;

/** Listener appelé quand une entrée de mapping est créée ou mise à jour */
export type MappingSetListener = (vaultPath: string, entry: NoteMappingEntry) => void;

/** Interface publique du NoteMappingService */
export interface NoteMappingApi {
  /** Retourne l'entrée de mapping pour un chemin vault, ou null */
  getByPath(vaultPath: string): NoteMappingEntry | null;
  /** Retourne le chemin vault pour un noteId, ou null */
  getByNoteId(noteId: string): string | null;
  /** Crée ou met à jour une entrée de mapping (post-sync) */
  set(vaultPath: string, entry: NoteMappingEntry): void;
  /** Met à jour le chemin vault d'une entrée existante (renommage) */
  rename(oldPath: string, newPath: string): void;
  /** Supprime une entrée de mapping */
  delete(vaultPath: string): void;
  /** Supprime les entrées dont le chemin n'existe plus dans le vault */
  cleanOrphans(existingPaths: Set<string>): number;
  /** Retourne le nombre total d'entrées */
  get size(): number;
  /** Retourne toutes les entrées (lecture seule) */
  entries(): ReadonlyArray<[string, NoteMappingEntry]>;
  /** S'abonne aux créations/mises à jour d'entrées. Retourne un unsubscribe. */
  onSet(listener: MappingSetListener): () => void;
}
