export interface SyncNotePayload {
  vaultPath: string;
  /** Titre de la note (H1 ou basename) */
  title: string;
  content: string;
  frontmatter?: Record<string, unknown>;
  modifiedAt: string;
  /** Hash SHA-256 hex du contenu */
  hash: string;
}

export interface SyncBatchRequestDto {
  notes: SyncNotePayload[];
  /** Chemins des notes supprimées (pour US-002) */
  deletedPaths?: string[];
  /** UUID de session généré par ImportService. Absent pour les syncs incrémentaux. */
  importSessionId?: string;
  /** Vrai si ce batch est le dernier de l'import. Déclenche la finalisation du job côté API. */
  isLastBatch?: boolean;
}

export interface SyncNoteResult {
  vaultPath: string;
  noteId: string;
  status: 'created' | 'updated' | 'unchanged' | 'deleted' | 'error';
  error?: string;
}

export interface SyncBatchResponseDto {
  results: SyncNoteResult[];
  created: number;
  updated: number;
  unchanged: number;
  /** Nombre de suppressions (préparation US-002) */
  deleted: number;
  errors: number;
}
