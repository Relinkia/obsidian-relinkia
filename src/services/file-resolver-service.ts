import type { Plugin, TAbstractFile, TFile } from 'obsidian';
import type { NoteMappingApi } from '../types/note-mapping';
import type { RelinkiaSettings } from '../types/settings';

/**
 * Détermine quels fichiers du vault sont éligibles à la synchronisation
 * selon les paramètres d'exclusion configurés dans RelinkiaSettings.
 *
 * Utilisé par VaultWatcherService (événements temps réel) et ImportService (scan initial).
 */
export class FileResolverService {
  constructor(
    private readonly plugin: Plugin & { settings: RelinkiaSettings },
    private readonly noteMapping: NoteMappingApi
  ) {}

  private get settings(): RelinkiaSettings {
    return this.plugin.settings;
  }

  /**
   * Retourne tous les fichiers .md du vault éligibles à la synchronisation.
   * Utilise vault.getMarkdownFiles() — API Obsidian optimisée, filtrée sur .md.
   */
  getEligibleFiles(): TFile[] {
    return this.plugin.app.vault.getMarkdownFiles().filter((file) => this.isFileEligible(file));
  }

  /**
   * Détermine si un fichier est éligible à la synchronisation.
   *
   * Règles (dans l'ordre d'évaluation) :
   * 1. Extension .md uniquement
   * 2. Exclusion permanente de .obsidian/ (quel que soit le mode)
   * 3. Mode 'include_only' : le fichier doit être dans un dossier listé dans includedFolders
   * 4. Mode 'exclude'      : le fichier ne doit pas être dans excludedFolders
   * 5. excludePatterns     : le fichier ne doit pas matcher un pattern glob (appliqué en dernier)
   */
  isFileEligible(file: TAbstractFile): boolean {
    const path = file.path;

    // 1. Markdown uniquement
    if (!path.endsWith('.md')) return false;

    // 2. Toujours exclure .obsidian/
    if (path.startsWith('.obsidian/') || path === '.obsidian') return false;

    const { exclusionMode, excludedFolders, includedFolders, excludePatterns } = this.settings;

    if (exclusionMode === 'include_only') {
      // Mode liste blanche : le fichier doit être dans un dossier inclus
      if (includedFolders.length === 0) return false;
      const inIncluded = includedFolders.some((folder) => {
        const normalized = folder.endsWith('/') ? folder : `${folder}/`;
        return path.startsWith(normalized);
      });
      if (!inIncluded) return false;
    } else {
      // Mode 'exclude' (défaut) : le fichier ne doit pas être dans un dossier exclu
      const inExcluded = excludedFolders.some((folder) => {
        const normalized = folder.endsWith('/') ? folder : `${folder}/`;
        return path.startsWith(normalized);
      });
      if (inExcluded) return false;
    }

    // 5. Patterns glob (appliqués après le filtrage par dossiers)
    if (excludePatterns.length > 0) {
      const matchesPattern = excludePatterns.some((pattern) =>
        this.matchesGlobPattern(path, pattern)
      );
      if (matchesPattern) return false;
    }

    return true;
  }

  /**
   * Détermine si un chemin vault est éligible à la synchronisation.
   * Délègue à isFileEligible() en construisant un objet minimal.
   * Utilisé par RelinkiaSettingTab pour détecter les notes impactées lors du changement d'exclusions.
   */
  isPathEligible(vaultPath: string): boolean {
    return this.isFileEligible({ path: vaultPath } as TAbstractFile);
  }

  /**
   * Retourne les fichiers éligibles dont le contenu a changé depuis le dernier import.
   * Détection : hash calculé ≠ noteMapping[path].lastSyncHash, ou fichier absent du mapping.
   *
   * Utilisé par ImportPrepModal pour afficher le nombre de notes à importer.
   */
  async getModifiedFilesSinceLastSync(): Promise<TFile[]> {
    const eligibleFiles = this.getEligibleFiles();
    const modified: TFile[] = [];

    for (const file of eligibleFiles) {
      const entry = this.noteMapping.getByPath(file.path);
      if (entry === null) {
        // Jamais importé → considéré comme modifié
        modified.push(file);
        continue;
      }
      const content = await this.plugin.app.vault.read(file);
      const hash = await this.computeHash(content);
      if (hash !== entry.lastSyncHash) {
        modified.push(file);
      }
    }

    return modified;
  }

  /**
   * Évalue si un chemin de fichier correspond à un pattern glob minimaliste.
   * Patterns supportés : ** (multi-niveaux), * (intra-répertoire), ? (un char ≠ /)
   *
   * Exemples :
   *   '**\/*.excalidraw' → tout fichier se terminant par .excalidraw
   *   'Private/**'       → tout fichier dans le dossier Private/
   *   '*.md'             → fichier .md à la racine uniquement
   */
  private matchesGlobPattern(filePath: string, pattern: string): boolean {
    // Escape les caractères spéciaux regex (sauf * et ?)
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    // Split on ** first to handle multi-level wildcard before processing single *
    const parts = escaped.split('**');
    const withSinglestars = parts.map((part) => part.replace(/\*/g, '[^/]*'));
    const withAll = withSinglestars.join('.*');
    // ? → match un char sauf /
    const withQuestion = withAll.replace(/\?/g, '[^/]');

    const regex = new RegExp(`^${withQuestion}$`);
    return regex.test(filePath);
  }

  /**
   * Calcule le hash SHA-256 hex d'un contenu texte.
   * Utilise crypto.subtle natif (Electron/Chromium).
   *
   * NOTE : Identique à VaultWatcherService.computeHash — duplication intentionnelle
   * pour TS-002 (décision D2). Factorisation dans utils/hash.ts = dette technique future.
   */
  private async computeHash(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const buffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(buffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
}
