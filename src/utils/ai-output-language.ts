import type { Locale } from '../i18n';

/** Réglage de la langue des réponses de l'IA (sélecteur de l'onglet Conversation). */
export type AiLanguageChoice = 'fr' | 'en' | 'auto';

/** Langue de sortie acceptée par `POST /api/ai/chat/stream` (`outputLanguage`). */
export type AiOutputLanguage = 'fr' | 'en';

/**
 * Langue des réponses de l'IA (IMP-130, décision PO DO-6 du 2026-10-12) :
 * un choix explicite `fr` / `en` prime ; en mode `auto`, l'IA répond dans la langue de
 * l'interface du plugin, c'est-à-dire celle d'Obsidian retenue par l'i18n (`getLocale()` :
 * français si Obsidian est en français, anglais sinon).
 *
 * Même règle que le web (BUG-039, `apps/web/src/lib/ai-output-language.ts`).
 * Le type `Locale` étant `'en' | 'fr'`, l'ajout d'une langue d'interface sans langue de sortie
 * correspondante côté API casse la compilation ici : c'est voulu.
 */
export function resolveAiOutputLanguage(
  choice: AiLanguageChoice,
  uiLocale: Locale
): AiOutputLanguage {
  return choice === 'auto' ? uiLocale : choice;
}
