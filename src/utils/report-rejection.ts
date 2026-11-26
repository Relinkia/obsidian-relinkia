import { Notice } from 'obsidian';
import { t } from '../i18n';
import type { TranslationKey } from '../i18n';

/**
 * Clé i18n de la Notice générique d'échec d'une action déclenchée par l'utilisateur (TS-008).
 * TS-002 : migrée sous la règle i18n (RM7) — le texte vit dans les dictionnaires en/fr ; la Notice
 * est traduite au moment de l'échec, jamais à l'import du module.
 */
export const REJECTION_NOTICE_KEY = 'notice.actionFailed' satisfies TranslationKey;

/**
 * EPIC-OBS-006 TS-008 (doctrine OBJ-5) : gestionnaire de rejet pour un chemin de synchronisation ou réseau.
 * Le rejet est toujours journalisé (`console.error`, préfixe « Relinkia: ») ; `notify` ajoute une Notice
 * quand l'utilisateur a déclenché l'action. À utiliser en fin de chaîne : `promise.catch(reportRejection('…'))`.
 */
export function reportRejection(context: string, notify = false): (err: unknown) => void {
  return (err: unknown) => {
    console.error(`Relinkia: ${context}`, err);
    if (notify) new Notice(t(REJECTION_NOTICE_KEY));
  };
}
