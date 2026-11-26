// Lint officiel de l'annuaire Obsidian (Community directory) — EPIC-OBS-006 TS-001.
//
// `eslint-plugin-obsidianmd` (config `recommended`, version épinglée dans le package.json racine)
// reprend les règles de la revue automatique : une ERREUR bloque la publication, un warning non.
// Toute règle en erreur ici est une condition de done pour toute story qui touche le plugin (RM2).
//
// À lancer DEPUIS ce dossier (`nx lint obsidian-plugin` le fait) : le plugin de lint lit
// `manifest.json` dans le répertoire courant (minAppVersion pour `no-unsupported-api`, nom du
// plugin pour les règles réglages/commandes). Lancé d'ailleurs, ces contrôles s'éteignent sans
// bruit : la config refuse donc de se charger hors de ce dossier.
// Éditeur (VS Code) : `"eslint.workingDirectories": [{ "directory": "apps/obsidian-plugin",
// "changeProcessCWD": true }]` pour que l'extension charge cette config.
import path from 'node:path';
import { defineConfig } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';
import tseslint from 'typescript-eslint';
import noUiLiteral from './eslint-rules/no-ui-literal.mjs';

const projectDir = import.meta.dirname;
if (path.resolve(process.cwd()) !== projectDir) {
  throw new Error(
    `apps/obsidian-plugin/eslint.config.mjs doit être chargé avec cwd = ${projectDir} ` +
      `(cwd actuel : ${process.cwd()}). Lancer : nx lint obsidian-plugin`
  );
}

const TEST_FILES = ['__tests__/**/*.ts', 'src/**/__tests__/**/*.ts', 'src/**/*.spec.ts', 'src/**/*.test.ts'];

// ── i18n (TS-002 EPIC-OBS-006, RM7) ─────────────────────────────────────────────────────────
// `relinkia-i18n/no-ui-literal` (eslint-rules/no-ui-literal.mjs) : aucun libellé d'interface en
// dur passé au DOM ou aux API d'Obsidian — passer par t('clé') (src/i18n). Règle en ERROR.
// MODE « COMPTEUR NON CROISSANT » tant que la migration TS-003/006/007 n'est pas finie : les
// littéraux existants sont gelés, par fichier, dans eslint-suppressions.json (suppressions
// natives d'ESLint ≥ 9.24, chargées automatiquement depuis ce dossier). Conséquences :
//   - un littéral de PLUS dans un fichier → tous les littéraux du fichier sont signalés, lint rouge ;
//   - un littéral de MOINS → la cible `lint` reste verte (`--pass-on-unpruned-suppressions`, OBJ-1 :
//     une baisse ne casse jamais develop au merge) ; abaisser le gel : `nx run
//     obsidian-plugin:lint-prune-i18n`. L'EXACTITUDE du gel (aucun compteur obsolète) est exigée
//     par le VERIFY des stories de migration TS-003/006/007 et par le ci-check d'epic (ESLint
//     lancé SANS ce drapeau) ;
//   - plafond du TOTAL gelé : I18N_FROZEN_CEILING (__tests__/i18n/no-ui-literal.spec.ts) ; seules
//     les stories de migration l'abaissent, aucune ne le relève ;
//   - JAMAIS `--suppress-all` ni `--suppress-rule` sur une autre règle : le fichier ne doit contenir
//     que cette règle (contrôlé par __tests__/i18n/no-ui-literal.spec.ts).
// TRANSFERT DU GEL (déplacement ou découpage de fichier, ex. TS-005) — seule voie autorisée pour
// regeler : `node ../../node_modules/eslint/bin/eslint.js <nouveaux fichiers> --suppress-rule
// relinkia-i18n/no-ui-literal`, puis `nx run obsidian-plugin:lint-prune-i18n` ; le TOTAL gelé doit
// rester INCHANGÉ (à prouver dans le VERIFY de la story) et le plafond n'est pas modifié.
// LIMITES (OBJ-3, acceptées par le PO) : le compteur par fichier interdit un littéral nouveau NET,
// pas une SUBSTITUTION à compte égal ; un libellé qui passe par une variable ou une table n'est pas
// vu. La post-review des stories plugin vérifie le diff (aucun libellé nouveau en dur, tables comprises).
// BLOCAGE STRICT : quand le fichier ne contient plus aucune entrée, la story qui migre le dernier
// littéral le SUPPRIME ; la règle reste en error, sans gel. ATTEINT par TS-007 (EPIC-OBS-006) :
// fichier supprimé, plafond 0 ; regeler est interdit (__tests__/i18n/no-ui-literal.spec.ts).
export const I18N_RULE = 'relinkia-i18n/no-ui-literal';
// Liste blanche explicite (texte exact) : chaque entrée est justifiée.
export const UI_LITERAL_ALLOW = [
  'Relinkia', // marque, identique dans toutes les langues
  'English', // nom d'une langue dans sa propre langue (sélecteur de langue) — jamais traduit
  'Français', // idem
];

const NO_RELINKIA_IMPORT = {
  selector: "ImportDeclaration[source.value=/^@relinkia\\u002F/]",
  message: 'Plugin isolé : aucun import @relinkia/* (contrainte projet n°5, ADR-OBS-010).',
};

// Garde-fous locaux : ce que les règles officielles laissent passer (affectation d'une valeur
// calculée, vidage par chaîne vide) mais que la story TS-001 / RM6 interdit.
// ⚠️ ÉTENDRE, NE JAMAIS REDÉFINIR `no-restricted-syntax` : ESLint (flat config) REMPLACE les
// options d'une règle redéclarée par un bloc ultérieur, sans fusion. Une story qui ajoute un
// sélecteur l'ajoute à ce tableau exporté (ou fait `['error', ...LOCAL_GUARDS, nouveau]`).
// VERIFY-TS-001 A2 contrôle la présence de chacun de ces sélecteurs dans la config effective.
export const LOCAL_GUARDS = [
  {
    selector: "AssignmentExpression[left.type='MemberExpression'][left.object.property.name='style']",
    message: "Pas de style en JS : classe CSS (toggleClass, show/hide) ou setCssProps({ '--rlk-…': v }) pour une valeur calculée (RM6).",
  },
  {
    selector: "CallExpression[callee.property.name='setProperty'][callee.object.property.name='style']",
    message: "Pas de style.setProperty : setCssProps({ '--rlk-…': v }) (RM6).",
  },
  {
    selector: "AssignmentExpression[left.property.name=/^(innerHTML|outerHTML)$/]",
    message: "Pas d'innerHTML/outerHTML : construction DOM (createEl, createSvg) ; pour vider un élément, el.empty().",
  },
  {
    selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
    message: 'Pas d’insertAdjacentHTML : construction DOM (createEl).',
  },
  {
    // TS-008 : la double assertion efface le contrôle de type que les règles typées de
    // `recommended` (no-unsafe-*) exigent. Typer à la frontière : garde de type, type précis du
    // paramètre, ou augmentation du module `obsidian` (src/types/obsidian-internals.d.ts).
    selector: "TSAsExpression > TSAsExpression.expression[typeAnnotation.type='TSUnknownKeyword']",
    message: 'Pas de `as unknown as` : garde de type, type précis, ou augmentation de module obsidian (TS-008).',
  },
  {
    // US-008 (CA2) : `window.localStorage` / `sessionStorage` sont communs à tous les vaults de
    // l'appareil. `recommended` ne signale que le global nu `localStorage`, et en warning. Une
    // préférence locale passe par App.loadLocalStorage / App.saveLocalStorage
    // (src/utils/vault-local-storage.ts), propres au vault ouvert.
    selector: 'Identifier[name=/^(localStorage|sessionStorage)$/]',
    message:
      'Stockage local commun à tous les vaults : utiliser App.loadLocalStorage / App.saveLocalStorage (src/utils/vault-local-storage.ts, US-008 CA2).',
  },
  NO_RELINKIA_IMPORT,
];

export default defineConfig([
  { ignores: ['dist/**', 'node_modules/**', 'scripts/**', 'eslint-rules/**', '*.config.mjs', '*.config.mts'] },

  // Code livré + manifest : la config officielle, telle quelle.
  {
    files: ['src/**/*.ts', 'manifest.json'],
    ignores: TEST_FILES,
    extends: [obsidianmd.configs.recommended],
  },
  {
    files: ['src/**/*.ts'],
    ignores: TEST_FILES,
    languageOptions: { parserOptions: { project: './tsconfig.json', tsconfigRootDir: projectDir } },
    rules: { 'no-restricted-syntax': ['error', ...LOCAL_GUARDS] },
  },
  // manifest.json : analysé en JSON par le parser TypeScript, contrôle de forme en erreur
  // (warning dans `recommended`, mais une description non conforme bloque la soumission).
  {
    files: ['manifest.json'],
    languageOptions: { parser: tseslint.parser },
    extends: [tseslint.configs.disableTypeChecked],
    rules: { 'obsidianmd/validate-manifest': 'error' },
  },

  // i18n (TS-002) : garde-fou anti-littéraux sur le code livré — voir I18N_RULE plus haut.
  {
    files: ['src/**/*.ts'],
    ignores: TEST_FILES,
    plugins: { 'relinkia-i18n': { rules: { 'no-ui-literal': noUiLiteral } } },
    rules: { [I18N_RULE]: ['error', { allow: UI_LITERAL_ALLOW }] },
  },
  // Dictionnaire anglais : sentence case (règle de la config `recommendedWithLocalesEn` officielle).
  // Exceptions justifiées (TS-003) : la marque « Relinkia » et le nom de vue « Discoveries » (nom
  // propre, glossaire § 2) ; (TS-007) le sigle « BYOK » (glossaire § 3) et le nom propre
  // « Toulmin » (modèle argumentatif, glossaire § 5) ; les valeurs qui commencent par un
  // pictogramme (✓, ⚠️) ; les FRAGMENTS insérés dans une phrase (« today », « just now » à côté
  // des durées d'Intl, « this link… » après « Could not remove the link: »), dont la minuscule
  // initiale est voulue.
  {
    files: ['src/i18n/locales/en.ts'],
    rules: {
      'obsidianmd/ui/sentence-case-locale-module': [
        'warn',
        {
          ignoreWords: ['Relinkia', 'Discoveries', 'BYOK', 'Toulmin'],
          ignoreRegex: ['^(✓|⚠️|today$|just now$|this link )'],
        },
      ],
    },
  },

  // Tests : hors périmètre du scanner (non livrés) — lint TypeScript de base, sans typage.
  {
    files: TEST_FILES,
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', NO_RELINKIA_IMPORT],
    },
  },
]);
