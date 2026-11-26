import type { TFile } from 'obsidian';
import type { RelinkiaSettings } from './settings';

/**
 * Événement émis par l'ImportService pour informer les modals de progression.
 */
export interface ImportProgressEvent {
  type: 'batch_sent' | 'error' | 'completed' | 'cancelled' | 'unauthorized';
  /** Nombre de fichiers traités (succès + erreurs) */
  processed: number;
  /** Nombre total de fichiers éligibles */
  total: number;
  /** Nombre d'erreurs cumulées */
  errors: number;
  /** Index du batch (0-based) */
  batchIndex?: number;
  /** Message d'erreur (si type === 'error') */
  errorMessage?: string;
}

export type ImportProgressListener = (event: ImportProgressEvent) => void;

/**
 * Configuration injectée dans l'ImportService pour la testabilité.
 */
export interface ImportServiceConfig {
  /** Taille maximale d'un batch (défaut: 50) */
  batchSize?: number;
  /** Lire le contenu d'un fichier vault */
  readFile: (file: TFile) => Promise<string>;
  /** Sauvegarder des champs partiels dans les settings */
  saveSettings: (partial: Partial<RelinkiaSettings>) => Promise<void>;
  /** Persister le noteMapping dans data.json après chaque batch réussi */
  persistNoteMapping: () => Promise<void>;
}
