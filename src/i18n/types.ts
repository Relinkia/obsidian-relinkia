import type { en } from './locales/en';

/** Langues de l'interface du plugin. Ajouter une langue = un dictionnaire + une entrée ici. */
export type Locale = 'en' | 'fr';

/** Valeur plurielle : choisie par `Intl.PluralRules` selon le paramètre `count`. */
export interface PluralForms {
  readonly one: string;
  readonly other: string;
}

type Source = typeof en;

/** Clés de traduction : celles du dictionnaire anglais (source de vérité). */
export type TranslationKey = keyof Source;

/** Forme attendue d'un dictionnaire : mêmes clés que `en`, texte libre ou pluriel. */
export type Dictionary = {
  readonly [K in TranslationKey]: Source[K] extends string ? string : PluralForms;
};

/**
 * Noms des paramètres `{nom}` d'un gabarit : tout texte sans accolade entre `{` et `}` — même
 * grammaire que l'interpolation (`index.ts`) et le contrôle de complétude (OBJ-7).
 */
type ParamNames<S> = S extends `${string}{${infer P}}${infer Rest}` ? P | ParamNames<Rest> : never;

type TextOf<V> = V extends string ? V : V extends PluralForms ? V['one'] | V['other'] : never;

/** Paramètres d'une valeur : ceux du gabarit, plus `count` pour une valeur plurielle. */
type ParamsOf<V> = ParamNames<TextOf<V>> | (V extends string ? never : 'count');

/** Objet de paramètres : `count` d'une valeur plurielle est un NOMBRE (OBJ-7), le reste texte ou nombre. */
type ParamRecord<V> = V extends string
  ? Record<ParamsOf<V>, ParamValue>
  : Record<ParamsOf<V>, ParamValue> & { count: number };

/** Valeur interpolée : texte ou nombre (déjà formaté par l'appelant si besoin). */
export type ParamValue = string | number;

/**
 * Arguments après la clé pour une valeur `V` : aucun si le gabarit n'a pas de paramètre,
 * sinon un objet portant EXACTEMENT ses paramètres (oubli ou paramètre inconnu = erreur).
 */
export type ArgsOf<V> = [ParamsOf<V>] extends [never] ? [] : [params: ParamRecord<V>];

/** Arguments de `t(clé, …)` : dérivés de la valeur ANGLAISE de la clé. */
export type TranslateArgs<K extends TranslationKey> = ArgsOf<Source[K]>;

/**
 * Clés SANS paramètre (TS-003) : type des tables de clés (`Record<…, PlainKey>`), dont l'entrée
 * se traduit par `t(clé)` sans argument (une union de clés quelconques exigerait des paramètres).
 */
export type PlainKey = {
  [K in TranslationKey]: TranslateArgs<K> extends [] ? K : never;
}[TranslationKey];
