/**
 * Couche i18n locale au plugin (TS-002 EPIC-OBS-006) — anglais par défaut, français.
 *
 * - `t(clé, params?)` est la SEULE fonction de traduction : clé typée sur le dictionnaire
 *   anglais (clé inexistante = erreur de compilation), paramètres nommés `{nom}`.
 * - Langue effective = celle d'Obsidian, lue par `getLanguage()` (API 1.8.7, minAppVersion) :
 *   français si Obsidian est en français, anglais dans tous les autres cas. Obsidian impose un
 *   redémarrage pour changer de langue : la langue est résolue au chargement du plugin
 *   (`refreshLocale()` dans `onload`), puis à la demande si `t()` est appelée avant.
 * - Repli : une valeur absente ou vide dans la langue effective affiche la valeur anglaise,
 *   jamais la clé brute ni une chaîne vide.
 * - Aucune dépendance (contrainte n°5 : pas de `@relinkia/*`, pas de lib i18n embarquée).
 * - CONVENTION (OBJ-8) : jamais de `t()` au niveau du module (`const LABELS = { x: t('…') }`) :
 *   la valeur serait figée à l'import, avant `refreshLocale()` et avant le mock de langue des
 *   tests. Appeler `t()` au rendu, ou ranger des CLÉS dans les tables et traduire à l'affichage.
 */
import { getLanguage } from 'obsidian';
import { en } from './locales/en';
import { fr } from './locales/fr';
import type {
  Dictionary,
  Locale,
  ParamValue,
  PluralForms,
  TranslateArgs,
  TranslationKey,
} from './types';

export type { Locale, PlainKey, TranslationKey, TranslateArgs } from './types';

/** Dictionnaires par langue. `en` est la source et le repli. */
export const DICTIONARIES: Readonly<Record<Locale, Dictionary>> = { en, fr };

/** Langue d'Obsidian → langue de l'interface : `fr` (et `fr-*`) → français, sinon anglais. */
export function resolveLocale(obsidianLanguage: string | null | undefined): Locale {
  const lang = (obsidianLanguage ?? '').toLowerCase();
  return lang === 'fr' || lang.startsWith('fr-') ? 'fr' : 'en';
}

function readObsidianLanguage(): string {
  try {
    return getLanguage();
  } catch {
    // Environnement sans l'API (mock de test partiel) : anglais, langue par défaut d'Obsidian.
    return 'en';
  }
}

let currentLocale: Locale | null = null;

/** Relit la langue d'Obsidian. Appelée dans `onload` ; les tests l'appellent après un mock. */
export function refreshLocale(): Locale {
  currentLocale = resolveLocale(readObsidianLanguage());
  return currentLocale;
}

/** Langue effective de l'interface. */
export function getLocale(): Locale {
  return currentLocale ?? refreshLocale();
}

type RawValue = string | PluralForms | undefined;

function isPlural(value: RawValue): value is PluralForms {
  return typeof value === 'object' && value !== null;
}

function pick(value: RawValue, locale: Locale, count: ParamValue | undefined): string {
  if (!isPlural(value)) return value ?? '';
  const n = typeof count === 'number' ? count : Number(count);
  const category = new Intl.PluralRules(locale).select(Number.isFinite(n) ? n : 0);
  return category === 'one' ? value.one : value.other;
}

/** Paramètre `{nom}` : même grammaire que le type `ParamNames` (types.ts) et le test de complétude. */
export const PARAM_PATTERN = /\{([^{}]+)\}/g;

function interpolate(template: string, params: Record<string, ParamValue> | undefined): string {
  if (!params) return template;
  return template.replace(PARAM_PATTERN, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  );
}

/**
 * Traduction pure (testable) : valeur de `locale`, repli sur `en` si absente ou vide,
 * pluriel selon `params.count`, puis interpolation.
 */
export function translate(
  dictionaries: Readonly<Record<Locale, Readonly<Record<string, RawValue>>>>,
  locale: Locale,
  key: string,
  params?: Record<string, ParamValue>
): string {
  const count = params?.count;
  const localized = pick(dictionaries[locale]?.[key], locale, count);
  const text = localized !== '' ? localized : pick(dictionaries.en[key], 'en', count);
  return interpolate(text, params);
}

/** Traduit une clé dans la langue de l'interface. */
export function t<K extends TranslationKey>(key: K, ...args: TranslateArgs<K>): string {
  const params = args[0] as Record<string, ParamValue> | undefined;
  return translate(DICTIONARIES, getLocale(), key, params);
}
