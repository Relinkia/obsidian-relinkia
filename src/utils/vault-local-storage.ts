import type { App } from 'obsidian';

/**
 * Préférences locales propres au vault (EPIC-OBS-006 US-008, CA2).
 *
 * Passe par `App.loadLocalStorage` / `App.saveLocalStorage` (Obsidian ≥ 1.8.7, `minAppVersion`
 * du manifest) : Obsidian range la valeur sous une clé propre au vault ouvert, donc deux vaults du
 * même appareil ne partagent jamais une préférence. Ne jamais lire ni écrire `window.localStorage`
 * directement dans le plugin : la clé y serait commune à tous les vaults (sélecteur US-008 de
 * `LOCAL_GUARDS`, règle `no-restricted-syntax` de eslint.config.mjs).
 *
 * `app` absent (contexte de test sans application) : aucune préférence lue, aucune écrite.
 */
export function loadVaultLocal(app: App | undefined, key: string): unknown {
  if (!app) return null;
  const value: unknown = app.loadLocalStorage(key);
  return value ?? null;
}

/** Enregistre une valeur sérialisable pour ce vault seulement ; `null` efface l'entrée. */
export function saveVaultLocal(app: App | undefined, key: string, value: unknown): void {
  app?.saveLocalStorage(key, value);
}
