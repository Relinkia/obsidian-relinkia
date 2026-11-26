/**
 * Changement détecté dans le vault (création ou modification avec contenu réellement changé).
 */
export interface VaultChange {
  /** Chemin relatif du fichier dans le vault */
  vaultPath: string;
  /** Contenu Markdown complet du fichier */
  content: string;
  /** Hash SHA-256 hex du contenu */
  hash: string;
  /** Timestamp ISO de la modification */
  modifiedAt: string;
}

/**
 * Événement de suppression d'un fichier du vault.
 */
export interface VaultDeletion {
  /** Chemin relatif du fichier supprimé */
  vaultPath: string;
}

/**
 * Événement de renommage d'un fichier du vault.
 */
export interface VaultRename {
  /** Ancien chemin relatif */
  oldPath: string;
  /** Nouveau chemin relatif */
  newPath: string;
}

/**
 * Listener pour les événements de changement du vault.
 */
export interface VaultChangeListener {
  /** Appelé quand un fichier est créé ou modifié (avec changement réel de contenu). */
  onChange(change: VaultChange): void;
  /** Appelé quand un fichier .md est supprimé. */
  onDelete(deletion: VaultDeletion): void;
  /** Appelé quand un fichier .md est renommé. */
  onRename(rename: VaultRename): void;
}

/**
 * Configuration du VaultWatcherService.
 */
export interface VaultWatcherConfig {
  /** Délai de debounce en ms par fichier (défaut: 500) */
  debounceMs?: number;
}
