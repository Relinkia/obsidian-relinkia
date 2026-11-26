import type { NoteMapping } from './note-mapping';
import type { DiscoveryFilter } from './api-discoveries';

/** URL de production par défaut du serveur Relinkia. */
export const DEFAULT_SERVER_URL = 'https://api.relinkia.com/api';

// === Mode d'exclusion des fichiers ===
// 'exclude'      : synchroniser tout sauf les dossiers/patterns listés (comportement par défaut)
// 'include_only' : synchroniser uniquement les dossiers listés dans includedFolders
export type ExclusionMode = 'exclude' | 'include_only';

// === Types Plan & Crédits (EPIC-OBS-008) ===
/** Plans Relinkia exposés dans le plugin — alignés sur le contrat backend (BUG-176). */
export type UserPlan = 'free' | 'thinker' | 'thinker_byok';

/**
 * Profil utilisateur complet — réponse de GET /api/users/me
 * Contrat défini par EPIC-OBS-008, aligné sur le vrai UserDto backend (BUG-176).
 */
export interface UserProfile {
  id: string;
  email: string;
  /** Subscription (contrat backend réel) */
  subscription?: { plan: UserPlan; limits?: { maxNotes: number } };
  /** Mode IA actif */
  aiMode?: 'managed' | 'byok';
  /** Feature level pour contrôler l'accès aux features alpha/beta — US-002 EPIC-061 */
  featureLevel?: 'alpha' | 'beta' | 'all';
}

export interface RelinkiaSettings {
  // === Connexion ===
  /** URL du serveur API Relinkia (ex: https://api.relinkia.com/api) */
  serverUrl: string;
  /** Token d'acces JWT */
  accessToken: string | null;
  /** Token de rafraichissement JWT */
  refreshToken: string | null;
  /** Email de l'utilisateur connecte */
  userEmail: string | null;
  /** Nom affiche de l'utilisateur */
  userName: string | null;

  // === Exclusions ===
  /**
   * Mode de filtrage des fichiers éligibles à la synchronisation.
   * - 'exclude'      : exclure les dossiers/patterns listés (tous les autres sont inclus)
   * - 'include_only' : inclure uniquement les dossiers listés
   * Remplace l'ancien champ `excludedFolders` (liste simple) — EPIC-OBS-007.
   */
  exclusionMode: ExclusionMode;
  /**
   * Dossiers exclus de la synchronisation (mode 'exclude').
   * Conservé pour compatibilité avec les settings EPIC-OBS-002 existants.
   * Équivaut à excludedFolders dans l'ancienne version.
   * @deprecated Utiliser exclusionMode + excludedFolders combinés via FileResolverService
   */
  excludedFolders: string[];
  /**
   * Dossiers inclus (mode 'include_only' uniquement).
   * Ignoré si exclusionMode === 'exclude'.
   */
  includedFolders: string[];
  /**
   * Patterns glob à exclure de la synchronisation (ex: '**\/*.excalidraw', 'Private/**').
   * Appliqués après le filtrage par dossiers.
   */
  excludePatterns: string[];

  // === Synchronisation ===
  /**
   * Active ou désactive la synchronisation automatique des modifications vault.
   * Si false, les modifications sont détectées mais pas envoyées (mode manuel).
   */
  autoSyncEnabled: boolean;
  /**
   * Délai en millisecondes avant le flush de la queue de sync (debounce).
   * Correspond au DEFAULT_FLUSH_INTERVAL_MS de SyncService.
   * Valeur par défaut : 5000 (5 secondes).
   */
  syncDebounceMs: number;

  // === État d'import ===
  /**
   * Date ISO du dernier import initial réussi, ou null si jamais importé.
   *
   * NOTE — noteMapping ≡ importedFiles (spec EPIC-OBS-007) :
   * La spec EPIC-OBS-007 définit un champ `importedFiles: Record<string, string>` (path → hash SHA-256).
   * Ce champ n'est PAS créé ici car `noteMapping` (persisté séparément dans data.json via NoteMappingService)
   * couvre exactement ce besoin avec plus d'information :
   *   noteMapping[path].lastSyncHash  ≡  importedFiles[path]   (hash SHA-256)
   *   noteMapping[path].noteId                                  (bonus : ID Relinkia)
   *   noteMapping[path].lastSyncAt                              (bonus : timestamp)
   * Pour vérifier si une note est importée : noteMapping[path] !== undefined
   * Pour l'import incrémental : comparer computedHash !== noteMapping[path].lastSyncHash
   */
  lastImportDate: string | null;
  /** Nombre de notes importées lors du dernier import (pour affichage dans les settings). */
  lastImportCount: number;
  /**
   * true si un import est en cours ou a été interrompu.
   * Permet la reprise sur interruption au prochain démarrage du plugin.
   */
  importInProgress: boolean;
  /** Nombre total de fichiers éligibles estimé au début de l'import (pour la barre de progression). */
  importExpectedTotal: number;

  // === Préférences d'affichage ===
  /**
   * Onglet actif du panneau IA — DÉPRÉCIÉ (remplacé par noteTabMap pour la persistance par note).
   * Conservé pour backward compatibility et fallback.
   * EPIC-059 — TS-001 : 'decouvertes' retiré (vue indépendante ItemView)
   */
  activeTab: 'conversation' | 'reseau' | 'stimuler' | 'evolution' | 'scope';
  /**
   * Persistance de l'onglet actif par noteId.
   * Map: noteId → TabId actif pour cette note.
   * Limité à 50 entrées LRU pour éviter croissance infinie.
   * Par défaut : 'conversation' pour toute note non présente.
   * Migration : 'suggestions'/'assistant' anciens → 'conversation'
   * EPIC-059 — TS-001 : 'decouvertes' retiré (vue indépendante ItemView)
   * EPIC-076 — US-076-004 : 'scope' ajouté (5e onglet panneau contextuel)
   */
  noteTabMap: Record<string, 'conversation' | 'reseau' | 'stimuler' | 'evolution' | 'scope'>;
  /**
   * Ordre d'accès LRU des notes pour le map noteTabMap.
   * Utilisé pour implémenter la limite de 50 entrées.
   * Quand une note atteint le sommet, elle remplace la plus ancienne.
   */
  noteTabMapOrder: string[];
  /** Afficher la terminologie académique Toulmin dans le graphe argumentatif — US-005 EPIC-026 */
  useToulminTerminology: boolean;
  /** Filtre actif dans la vue Découvertes — US-002 EPIC-060. */
  discoveriesActiveFilter: DiscoveryFilter;

  // =========================================================
  // === Plan & Crédits (EPIC-OBS-008) ===
  // =========================================================
  /**
   * Feature level de l'utilisateur : 'alpha', 'beta', 'all' (plan standard).
   * Contrôle l'accès à la vue Découvertes dans le plugin Obsidian.
   * null si jamais chargé (premier démarrage avant login).
   * Utilisateurs 'alpha' et 'beta' ont accès complet, 'all' n'a pas accès.
   * US-002 EPIC-061.
   */
  featureLevel: 'alpha' | 'beta' | 'all' | null;
  /**
   * Plan actuel de l'utilisateur, mis en cache localement depuis le serveur.
   * null si jamais chargé (premier démarrage avant login).
   */
  plan: UserPlan | null;
  /**
   * Crédits restants dans le cycle courant.
   * null si jamais chargé ou si plan BYOK (pas de limite).
   */
  credits: number | null;
  /**
   * Maximum de crédits alloués pour le cycle courant.
   * null si jamais chargé ou si plan BYOK.
   */
  creditsMax: number | null;
  /**
   * Date ISO de renouvellement des crédits.
   * null si plan BYOK (pas de cycle de crédits) ou si jamais chargé.
   */
  resetDate: string | null;
  /**
   * Date ISO du dernier refresh background réussi du profil.
   * Permet de détecter les données périmées.
   */
  profileLastSynced: string | null;

  // =========================================================
  // === BYOK (EPIC-OBS-008) ===
  // =========================================================
  /**
   * Mode BYOK activé : l'utilisateur utilise ses propres clés API.
   * Synchronisé avec plan === 'byok' côté serveur.
   */
  byokEnabled: boolean;
  /**
   * Masque d'affichage de la clé Anthropic (ex: 'sk-ant-••••••1234').
   * JAMAIS la clé en clair — les clés réelles sont stockées côté backend (EPIC-030).
   * @see SPIKE-053
   */
  byokAnthropicMask: string | null;

  // =========================================================
  // === Analyse vault (EPIC-OBS-008) ===
  // =========================================================
  /**
   * Fréquence de déclenchement de l'analyse.
   * Préférence locale — le comportement est implémenté dans une epic dédiée.
   */
  analysisFrequency: 'on_save' | 'manual' | 'interval_15m';
  /**
   * Nombre maximum de concepts extraits par note.
   * Plage : 3-15.
   */
  maxConceptsPerNote: number;

  // === Dernier import IA (IMP-011) ===
  /**
   * Statut du dernier import finalisé côté IA.
   * null si jamais reçu depuis le plugin.
   */
  lastImportAiStatus: 'done' | 'partial' | 'failed' | null;
  /** Nombre de notes indexées lors du dernier import IA. */
  lastImportAiNotesIndexed: number;
  /** Nombre de connexions inférées lors du dernier import IA. */
  lastImportAiConnections: number;
  /** Nombre de concepts extraits lors du dernier import IA. */
  lastImportAiConcepts: number;
  /** Durée totale du dernier import IA en secondes (null si non disponible). */
  lastImportAiDurationSec: number | null;
  /** Date ISO de fin du dernier traitement IA (IMP-023). */
  lastImportAiDate: string | null;

  // =========================================================
  // === Avancé (EPIC-OBS-008) ===
  // =========================================================
  /**
   * Active les logs de debug détaillés en console.
   * Désactivé par défaut pour la production.
   */
  debugLogs: boolean;
  /**
   * Active le champ URL serveur personnalisé dans la section Avancé.
   * false par défaut — le champ est masqué pour les utilisateurs finaux.
   * IMP-002 : permet de cibler un serveur staging/local pour les tests.
   */
  useCustomServerUrl: boolean;
}

export const DEFAULT_SETTINGS: RelinkiaSettings = {
  // Connexion
  serverUrl: DEFAULT_SERVER_URL,
  accessToken: null,
  refreshToken: null,
  userEmail: null,
  userName: null,
  // Exclusions
  exclusionMode: 'exclude',
  excludedFolders: [],
  includedFolders: [],
  excludePatterns: [],
  // Synchronisation
  autoSyncEnabled: true,
  syncDebounceMs: 5000,
  // État d'import
  lastImportDate: null,
  lastImportCount: 0,
  importInProgress: false,
  importExpectedTotal: 0,
  // Préférences
  activeTab: 'conversation',
  noteTabMap: {},
  noteTabMapOrder: [],
  useToulminTerminology: false,
  discoveriesActiveFilter: 'all',
  // Plan & Crédits (EPIC-OBS-008)
  featureLevel: null,
  plan: null,
  credits: null,
  creditsMax: null,
  resetDate: null,
  profileLastSynced: null,
  // BYOK (EPIC-OBS-008)
  byokEnabled: false,
  byokAnthropicMask: null,
  // Analyse vault (EPIC-OBS-008)
  analysisFrequency: 'on_save',
  maxConceptsPerNote: 8,
  // Avancé (EPIC-OBS-008)
  debugLogs: false,
  useCustomServerUrl: false,
  // Dernier import IA (IMP-011)
  lastImportAiStatus: null,
  lastImportAiNotesIndexed: 0,
  lastImportAiConnections: 0,
  lastImportAiConcepts: 0,
  lastImportAiDurationSec: null,
  lastImportAiDate: null,
};

/** Structure complète persistée dans data.json */
export interface PluginData extends RelinkiaSettings {
  /** Mapping des notes synchronisées */
  noteMapping?: NoteMapping;
}

/** Reponse du endpoint POST /auth/login */
export interface LoginResponse {
  user: {
    id: string;
    email: string;
    profile: {
      name: string;
    };
    /** Feature level (EPIC-061) */
    featureLevel?: 'alpha' | 'beta' | 'all';
    /** Subscription (contrat backend réel — BUG-176) */
    subscription?: { plan: UserPlan; limits?: { maxNotes: number } };
  };
  accessToken: string;
  refreshToken: string;
}

/** Reponse du endpoint POST /auth/refresh */
export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
}

/**
 * Reponse du endpoint GET /api/users/me
 * Aligné sur le vrai UserDto backend (BUG-176) : subscription.plan + featureLevel.
 */
export interface UserMeResponse {
  id: string;
  email: string;
  profile: {
    name: string;
    /** Préférences du compte (sous-ensemble lu par le plugin). */
    preferences?: {
      /** IMP-131 — langue des réponses de l'IA choisie dans le chat, commune au web. */
      aiOutputLanguage?: 'auto' | 'fr' | 'en';
    };
  };
  /** Feature level (EPIC-061) */
  featureLevel?: 'alpha' | 'beta' | 'all';
  /** Subscription (contrat backend réel — BUG-176) */
  subscription?: { plan: UserPlan; limits?: { maxNotes: number } };
  /** Mode IA actif (EPIC-OBS-008) */
  aiMode?: 'managed' | 'byok';
}
