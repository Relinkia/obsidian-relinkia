/**
 * Statuts possibles du service de synchronisation.
 */
export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline' | 'disabled';

/**
 * Événement émis par le SyncService pour informer les consommateurs (ex: status bar).
 */
export interface SyncStatusEvent {
  status: SyncStatus;
  /** Nombre de notes en attente dans la queue */
  pendingCount: number;
  /** Dernière erreur rencontrée (si status === 'error') */
  lastError?: string;
}

/**
 * Listener pour les changements de statut du SyncService.
 * Sera utilisé par US-004 (status bar).
 */
export type SyncStatusListener = (event: SyncStatusEvent) => void;

/**
 * Représentation sérialisable de la queue de sync pour la persistance dans data.json.
 */
export interface PersistedSyncQueue {
  /** Notes modifiées en attente de sync */
  queue: Array<{
    vaultPath: string;
    content: string;
    hash: string;
    modifiedAt: string;
  }>;
  /** Chemins des notes supprimées en attente de sync */
  deletedPaths: string[];
}

/**
 * Configuration du SyncService.
 */
export interface SyncServiceConfig {
  /** Nombre max de notes par batch (défaut: 20) */
  maxBatchSize?: number;
  /** Délai max avant flush en ms (défaut: 5000) */
  flushIntervalMs?: number;
  /** Nombre max de tentatives en cas d'erreur (défaut: 3) */
  maxRetries?: number;
  /** Fonction pour lire le contenu d'un fichier vault (injection pour testabilité) */
  readFile?: (vaultPath: string) => Promise<string>;
  /** Fonction retournant les dossiers exclus actuels (injection pour testabilité) */
  getExcludedFolders?: () => string[];
  /** Fonction retournant si la synchronisation automatique est activée (injection pour testabilité) */
  getAutoSyncEnabled?: () => boolean;
  /** Fonction pour persister la queue dans data.json (injection pour testabilité) */
  persistQueue?: (queue: PersistedSyncQueue) => Promise<void>;
}
