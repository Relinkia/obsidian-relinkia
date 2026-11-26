// Garde-fou anti-littéraux d'interface du plugin Obsidian (TS-002 EPIC-OBS-006, RM7).
//
// La règle racine `i18next/no-literal-string` ne voit que le JSX : elle ignore les textes passés
// au DOM vanilla et aux API d'Obsidian. Cette règle signale un LITTÉRAL DE TEXTE (chaîne ou
// gabarit dont la partie statique contient au moins une lettre) passé à une API qui produit du
// texte VISIBLE :
//   - texte d'élément : createEl/createDiv/createSpan/createSvg({ text, title, placeholder,
//     attr: { aria-label, aria-description, title, placeholder, alt } }), setText, appendText,
//     append/prepend(texte), document.createTextNode, insertAdjacentText(position, texte),
//     affectation de textContent / innerText / title / placeholder / ariaLabel / alt ;
//   - attributs : setAttribute / setAttr('aria-label' | 'aria-description' | 'title' |
//     'placeholder' | 'alt', texte) ;
//   - Obsidian : new Notice(texte), addCommand({ name }), addRibbonIcon(icône, info-bulle),
//     setTooltip(el, texte) et .setTooltip(texte), réglages et modales (setName, setDesc,
//     setButtonText, setPlaceholder, setTitle, addOption(valeur, libellé)), getDisplayText(),
//     Notice#setMessage, Modal#setContent, SuggestModal (emptyStateText =, setInstructions([{ purpose }])) ;
//   - dialogues natifs : confirm / alert / prompt (fonction libre ou window.*).
// Un littéral est suivi à travers `+`, `? :`, `??`, `||`, `&&` et les assertions de type.
//
// LIMITES ASSUMÉES (TS-002, arbitrage PO OBJ-3) :
//   - un libellé qui transite par une variable, un paramètre ou une table (`const LABELS = { … }`)
//     n'est pas vu ;
//   - le gel compte par fichier : il interdit un littéral nouveau NET, pas une SUBSTITUTION (un
//     littéral remplacé par un autre à compte égal passe).
// L'inventaire de migration (TS-003/006/007) ne se limite donc pas au compteur de cette règle, et
// la post-review des stories plugin vérifie qu'aucun libellé nouveau en dur n'entre dans le diff.
//
// EXCEPTIONS : liste blanche explicite `allow` (texte exact, après trim), déclarée et commentée
// dans eslint.config.mjs (marques, noms de langue dans leur propre langue). Le contenu
// utilisateur et les identifiants techniques ne sont pas des littéraux de texte aux positions
// ci-dessus et ne sont donc pas signalés.

const LETTER = /\p{L}/u;
const TEXT_ATTRS = new Set(['aria-label', 'aria-description', 'title', 'placeholder', 'alt']);
const ASSIGNED_TEXT_PROPS = new Set([
  'textContent',
  'innerText',
  'title',
  'placeholder',
  'ariaLabel',
  'alt',
  'emptyStateText', // SuggestModal
]);
const OPTION_TEXT_KEYS = new Set(['text', 'title', 'placeholder']);
// createEl(tag, options) / createSvg(tag, options) ; createDiv(options) / createSpan(options).
const CREATE_OPTIONS_ARG = { createEl: 1, createSvg: 1, createDiv: 0, createSpan: 0 };
// Méthodes dont un argument est un texte visible → position de cet argument.
const METHOD_TEXT_ARG = {
  setText: 0,
  setName: 0,
  setDesc: 0,
  setButtonText: 0,
  setTooltip: 0,
  setPlaceholder: 0,
  setTitle: 0,
  addRibbonIcon: 1,
  addOption: 1,
  appendText: 0,
  createTextNode: 0,
  insertAdjacentText: 1,
  setMessage: 0, // Notice#setMessage
  setContent: 0, // Modal#setContent
};
// Méthodes dont TOUS les arguments sont des contenus (nœuds ou textes) : Element#append / prepend.
const METHOD_TEXT_ALL_ARGS = new Set(['append', 'prepend']);
// Dialogues natifs : fonction libre ou `window.*` ; le message est le premier argument.
const NATIVE_DIALOGS = new Set(['confirm', 'alert', 'prompt']);

function propertyKey(prop) {
  if (prop.type !== 'Property' || prop.computed) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal') return String(prop.key.value);
  return null;
}

function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: "Interdit les libellés d'interface en dur : passer par t('clé') (RM7)." },
    schema: [
      {
        type: 'object',
        properties: { allow: { type: 'array', items: { type: 'string' }, uniqueItems: true } },
        additionalProperties: false,
      },
    ],
    messages: {
      literal: "Libellé d'interface en dur ({{sink}}) : passer par t('clé') et les dictionnaires en/fr (RM7, TS-002).",
    },
  },
  create(context) {
    const allow = new Set((context.options[0]?.allow ?? []).map((s) => s.trim()));

    function isTextLiteral(text) {
      return LETTER.test(text) && !allow.has(text.trim());
    }

    function collect(node, out) {
      if (!node) return out;
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string' && isTextLiteral(node.value)) out.push(node);
          break;
        case 'TemplateLiteral':
          if (isTextLiteral(node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(''))) out.push(node);
          break;
        case 'BinaryExpression':
          if (node.operator === '+') {
            collect(node.left, out);
            collect(node.right, out);
          }
          break;
        case 'ConditionalExpression':
          collect(node.consequent, out);
          collect(node.alternate, out);
          break;
        case 'LogicalExpression':
          collect(node.left, out);
          collect(node.right, out);
          break;
        case 'TSAsExpression':
        case 'TSNonNullExpression':
        case 'TSSatisfiesExpression':
        case 'TSTypeAssertion':
          collect(node.expression, out);
          break;
        default:
          break;
      }
      return out;
    }

    function check(expr, sink) {
      for (const node of collect(expr, [])) context.report({ node, messageId: 'literal', data: { sink } });
    }

    function checkOptions(options, sink) {
      if (!options || options.type !== 'ObjectExpression') return;
      for (const prop of options.properties) {
        const key = propertyKey(prop);
        if (!key) continue;
        if (OPTION_TEXT_KEYS.has(key)) check(prop.value, `${sink}.${key}`);
        else if (key === 'attr' && prop.value.type === 'ObjectExpression') {
          for (const attr of prop.value.properties) {
            const name = propertyKey(attr);
            if (name && TEXT_ATTRS.has(name)) check(attr.value, `${sink}.attr.${name}`);
          }
        }
      }
    }

    function visitReturns(statement) {
      if (!statement) return;
      switch (statement.type) {
        case 'ReturnStatement':
          check(statement.argument, 'getDisplayText');
          break;
        case 'BlockStatement':
          statement.body.forEach(visitReturns);
          break;
        case 'IfStatement':
          visitReturns(statement.consequent);
          visitReturns(statement.alternate);
          break;
        case 'SwitchStatement':
          statement.cases.forEach((c) => c.consequent.forEach(visitReturns));
          break;
        case 'TryStatement':
          visitReturns(statement.block);
          if (statement.handler) visitReturns(statement.handler.body);
          visitReturns(statement.finalizer);
          break;
        default:
          break;
      }
    }

    return {
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Notice') check(node.arguments[0], 'Notice');
      },
      CallExpression(node) {
        const name = calleeName(node.callee);
        if (!name) return;
        if (Object.hasOwn(CREATE_OPTIONS_ARG, name)) {
          checkOptions(node.arguments[CREATE_OPTIONS_ARG[name]], name);
          return;
        }
        if (name === 'setAttribute' || name === 'setAttr') {
          const attr = node.arguments[0];
          if (attr?.type === 'Literal' && TEXT_ATTRS.has(String(attr.value))) {
            check(node.arguments[1], `${name}('${attr.value}')`);
          }
          return;
        }
        if (name === 'addCommand') {
          const options = node.arguments[0];
          if (options?.type === 'ObjectExpression') {
            for (const prop of options.properties) if (propertyKey(prop) === 'name') check(prop.value, 'addCommand.name');
          }
          return;
        }
        if (
          NATIVE_DIALOGS.has(name) &&
          (node.callee.type === 'Identifier' ||
            (node.callee.object.type === 'Identifier' && node.callee.object.name === 'window'))
        ) {
          check(node.arguments[0], name);
          return;
        }
        if (name === 'setInstructions' && node.callee.type === 'MemberExpression') {
          const list = node.arguments[0];
          if (list?.type === 'ArrayExpression') {
            for (const item of list.elements) {
              if (item?.type !== 'ObjectExpression') continue;
              for (const prop of item.properties) if (propertyKey(prop) === 'purpose') check(prop.value, 'setInstructions.purpose');
            }
          }
          return;
        }
        if (METHOD_TEXT_ALL_ARGS.has(name) && node.callee.type === 'MemberExpression') {
          for (const arg of node.arguments) check(arg, name);
          return;
        }
        // Fonction libre d'Obsidian : setTooltip(el, texte).
        if (name === 'setTooltip' && node.callee.type === 'Identifier') {
          check(node.arguments[1], 'setTooltip');
          return;
        }
        if (Object.hasOwn(METHOD_TEXT_ARG, name) && node.callee.type === 'MemberExpression') {
          check(node.arguments[METHOD_TEXT_ARG[name]], name);
        }
      },
      AssignmentExpression(node) {
        const left = node.left;
        if (
          left.type === 'MemberExpression' &&
          !left.computed &&
          left.property.type === 'Identifier' &&
          ASSIGNED_TEXT_PROPS.has(left.property.name)
        ) {
          check(node.right, `.${left.property.name} =`);
        }
      },
      MethodDefinition(node) {
        if (node.key.type === 'Identifier' && node.key.name === 'getDisplayText' && node.value.body) {
          visitReturns(node.value.body);
        }
      },
    };
  },
};
