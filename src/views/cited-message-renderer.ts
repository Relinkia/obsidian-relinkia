import { MarkdownRenderer, setIcon } from 'obsidian';
import type { App, Component } from 'obsidian';
import type { ChatCitedResponse, ChatCitedSource } from '../types/chat-citations';
import { t } from '../i18n';

/**
 * Rendu vanilla-DOM d'un message IA enrichi avec citations inline.
 *
 * Port fonctionnel du composant web `CitedMessage` (libs/notes/ui/src/chat) —
 * ADR-OBS-010 interdit tout import `@relinkia/*`, la logique est donc recopiée.
 * Parité fonctionnelle, pas pixel-perfect : badges inline et panneau sources.
 * Écart volontaire avec le web : la story impose des badges NUMÉROTÉS `[1]`, `[2]`…
 * (survol = titre complet) là où le web affiche le titre tronqué.
 * Le bandeau d'affirmations non sourcées relève de US-002 (hors périmètre ici).
 *
 * Remplace les pastilles de sources en pied de réponse (RG1 : exclusion mutuelle,
 * les deux ne s'affichent jamais ensemble). Appelé une fois le flux terminé (CA2)
 * et au rechargement d'une conversation (CA5).
 *
 * US-001 EPIC-OBS-011 — Chat : citations inline et restitution au rechargement.
 */

/**
 * Libellés de l'interface citée (TS-003 EPIC-OBS-006) : traduits à l'appel par `t()` (langue
 * de l'interface, OBJ-8). Le titre de la source est un contenu utilisateur, jamais traduit.
 */
export const CITED_LABELS = {
  badgeAriaLabel: (num: number, title: string): string =>
    t('conversation.citation.badge', { num, title }),
  sourcesToggle: (count: number): string => t('conversation.citation.sources', { count }),
  citedCount: (count: number): string => t('conversation.citation.count', { count }),
  sourceNotFound: (): string => t('conversation.citation.notFound'),
} as const;

/** Panneau sources déplié par défaut si ≤ ce nombre de sources. */
const SOURCES_EXPAND_THRESHOLD = 3;
/** Classe d'état « masqué » de styles.css (BUG-787) : le panneau replié (RM2). */
const HIDDEN_CLASS = 'relinkia-hidden';

/**
 * Sentinelles de position des badges, posées dans le texte brut de la réponse À LA
 * PLACE des marqueurs `[SOURCE_N]`, puis remplacées par les badges après rendu.
 * Caractères « ⟦ ⟧ » (ponctuation Unicode, comme le marqueur `[SOURCE_N]` qu'elles
 * remplacent : même comportement vis-à-vis des règles d'emphase Markdown), absents
 * des réponses usuelles — si la réponse en contient, on bascule sur le repli.
 */
const SENTINEL_OPEN = '⟦';
const SENTINEL_CLOSE = '⟧';
const SENTINEL = /⟦(\d+)⟧/;

/**
 * Marqueur de citation, IDENTIQUE à `CitationEngineService.SOURCE_MARKER_REGEX` de
 * l'API (N sur 1 ou 2 chiffres). Une « suite » = marqueurs séparés seulement par des
 * espaces/tabulations (`[SOURCE_1][SOURCE_3]`) : un seul groupe de badges. Les blancs
 * qui précèdent la suite (retours à la ligne compris) sont capturés (`lead`), ainsi
 * que la fin de ligne qui la suit si la ligne ne contient rien d'autre (`eol`).
 */
const MARKER = /\[SOURCE_(\d{1,2})\]/g;
const MARKER_RUN = /(\s*)(\[SOURCE_\d{1,2}\](?:[ \t]*\[SOURCE_\d{1,2}\])*)([ \t]*(?:\r?\n|$))?/g;
/** Ligne réduite à des marqueurs : retirée en entier (fin de ligne comprise). */
const MARKER_ONLY_LINE =
  /^[ \t]*\[SOURCE_\d{1,2}\](?:[ \t]*\[SOURCE_\d{1,2}\])*[ \t]*(?:\r?\n|$)/gm;
/** URL nue (ou domaine `www.`, autolien étendu) se terminant juste avant le marqueur. */
const URL_BEFORE = /(?:https?:\/\/|www\.)[^\s<]*$/;
/**
 * Lignes dont la syntaxe de bloc serait cassée par un texte ajouté en fin de ligne
 * (exceptions D7 — une suite de marqueurs qui les suit n'y est PAS réancrée : le
 * groupe reste à la place du marqueur). Une alternative par forme (PO 2026-10-13),
 * chacune verrouillée par une fixture et un mutant :
 * ouverture/clôture de bloc de code (backticks, tildes) ; ligne de tableau qui
 * commence par `|`, ou qui FINIT par `|` (rangée GFM sans barre initiale) ; soulignement
 * de titre setext `=` ; ligne faite d'un SEUL `-` (soulignement setext d'un caractère,
 * `Titre⏎-`, ou item de liste vide) ; `-` répétés (séparateur ou soulignement setext) ;
 * séparateurs `***` et `___`. La ligne testée finit toujours par un caractère non
 * blanc (les blancs qui précèdent la suite appartiennent à la capture `lead`).
 */
const NO_REANCHOR_LINE =
  /^[ \t]*(?:`{3,}|~{3,})|^[ \t]*\||\|$|^[ \t]*(?:=+|-|-{2,}|\*{3,}|_{3,})[ \t]*$/;

/**
 * Unité insécable (D9, PO 2026-10-13) : le badge est un élément en ligne ATOMIQUE
 * (`<button>`) ; le navigateur peut couper la ligne juste avant ou juste après lui,
 * même sans blanc (A4.b : badge seul à la ligne après le point d'un `li`, ligne
 * visuelle commençant par « : »). Le groupe est donc enveloppé, avec le dernier mot
 * qui le précède et la ponctuation qui le suit, dans un `span` de cette classe
 * (`white-space: nowrap` dans styles.css — aucun style en JS).
 */
const ANCHOR_CLASS = 'relinkia-chat-citation-anchor';
/**
 * Ponctuation qui suit le groupe : blancs horizontaux (insécables compris — « [1] : »
 * de la typographie française) puis ponctuation fermante, finale ou autre (`. , : ; !
 * ? ) » …`), jusqu'au blanc suivant. Une ponctuation ouvrante ou un tiret ne sont pas
 * liés (une ligne peut commencer par eux).
 */
const TRAILING_PUNCTUATION = /^[ \t\u00a0\u202f]*[\p{Pe}\p{Pf}\p{Po}]\S*/u;
/**
 * Éléments de mise en forme en ligne qui peuvent porter le « dernier mot » : s'ils en
 * contiennent plusieurs, ils sont scindés (deux éléments frères identiques, rendu
 * inchangé) pour que seul le dernier mot entre dans l'unité — une longue phrase en gras
 * insécable déborderait d'un panneau étroit.
 */
const SPLITTABLE_TAGS = new Set(['B', 'DEL', 'EM', 'I', 'MARK', 'S', 'SMALL', 'STRONG', 'U']);
/** Éléments en ligne pris ENTIERS dans l'unité (lien, code, unité voisine…) : jamais scindés. */
const WHOLE_TAGS = new Set(['A', 'ABBR', 'CODE', 'KBD', 'SPAN', 'SUB', 'SUP']);

export interface CitedMessageCallbacks {
  /** Ouverture d'une source (badge ou item du panneau). RG2/CA4 gérés par l'appelant. */
  onSourceClick: (source: ChatCitedSource) => void;
}

/**
 * Vrai si la réponse citée peut remplacer les pastilles : au moins une source
 * ET au moins un segment. Règle unique partagée par les trois points d'appel
 * (fin de flux, rechargement, retour au chat) — CA3/CA5. Sans segment, le rendu
 * cité serait une bulle vide : on garde alors le texte brut et les pastilles.
 */
export function hasRenderableCitations(
  citations: ChatCitedResponse | undefined | null
): citations is ChatCitedResponse {
  return !!citations && citations.sources.length > 0 && citations.segments.length > 0;
}

/**
 * Compte le nombre de fois que chaque source (par index 1-based) est citée
 * à travers les segments. Partagé avec les tests. Port de `computeCitationCounts`.
 */
export function computeCitationCounts(citations: ChatCitedResponse): Map<number, number> {
  const counts = new Map<number, number>();
  for (const seg of citations.segments) {
    for (const idx of seg.citations) {
      counts.set(idx, (counts.get(idx) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Numéro affiché de chaque source (clé = `source.index` de l'API), stable dans la
 * réponse : même source = même numéro. Numérotation 1..N par ordre de première
 * citation dans le texte, puis les sources jamais citées dans l'ordre de `sources`.
 * (L'`index` brut de l'API est un rang de recherche, non contigu : ex. 5, 9, 10.)
 */
export function computeDisplayNumbers(
  citations: ChatCitedResponse,
  content?: string
): Map<number, number> {
  const known = new Set(citations.sources.map((s) => s.index));
  const numbers = new Map<number, number>();
  const assign = (idx: number): void => {
    if (known.has(idx) && !numbers.has(idx)) numbers.set(idx, numbers.size + 1);
  };
  // Chemin inline : ordre de lecture = ordre des marqueurs du texte brut (l'API, elle,
  // met en attente un marqueur qui précède tout texte : segment `[2, 1]`). Les
  // segments restent la référence du repli.
  if (content) for (const m of content.matchAll(MARKER)) assign(Number(m[1]));
  for (const seg of citations.segments) seg.citations.forEach(assign);
  for (const source of citations.sources) assign(source.index);
  return numbers;
}

/**
 * Retire les marqueurs `[SOURCE_N]` (et les blancs horizontaux qui les précèdent) ;
 * une ligne réduite à des marqueurs est retirée en entier (comme au réancrage D7).
 */
export function stripSourceMarkers(text: string): string {
  return text.replace(MARKER_ONLY_LINE, '').replace(/[ \t]*\[SOURCE_\d{1,2}\]/g, '');
}

/**
 * Vrai si le texte brut `content` et les `segments` de l'API décrivent la même
 * réponse : mêmes caractères hors blancs une fois les marqueurs retirés (l'API
 * rogne les blancs autour des marqueurs, rien d'autre) et même ensemble de sources
 * citées (marqueurs d'index ≥ 1, comme l'API). Sinon : repli (badges en fin de corps).
 */
export function isContentConsistent(content: string, citations: ChatCitedResponse): boolean {
  const signature = (text: string): string => text.replace(/\s+/g, '');
  const segmentsText = citations.segments.map((s) => s.text).join('');
  if (signature(stripSourceMarkers(content)) !== signature(segmentsText)) return false;
  const fromContent = new Set(
    [...content.matchAll(MARKER)].map((m) => Number(m[1])).filter((n) => n >= 1)
  );
  const fromSegments = new Set(citations.segments.flatMap((s) => s.citations));
  return (
    fromContent.size === fromSegments.size && [...fromContent].every((n) => fromSegments.has(n))
  );
}

/**
 * Réécrit le contenu d'une bulle assistant en rendu cité.
 *
 * No-op (bulle inchangée, pastilles conservées) si la bulle n'a pas de conteneur
 * de contenu, si `hasRenderableCitations` est faux, ou si le rendu Markdown échoue.
 *
 * Stratégie inline (D7) : le texte brut COMPLET de la réponse (`content`, marqueurs
 * `[SOURCE_N]` et blancs compris — les segments de l'API, eux, sont rognés) est rendu
 * en une seule passe `MarkdownRenderer.render`, chaque suite de marqueurs étant
 * remplacée par une sentinelle ; chaque sentinelle est ensuite remplacée par le
 * groupe de badges de ses sources, à sa position exacte dans le texte rendu. La
 * structure (listes, titres, paragraphes, liens) est donc celle du rendu brut.
 * Les `segments` ne servent qu'au comptage et à la numérotation (D8).
 *
 * Replis explicites : `content` vide, contenant déjà « ⟦/⟧ », ou divergent des
 * segments (`isContentConsistent`) → texte brut sans marqueurs + un groupe de toutes
 * les sources citées en fin de corps. Marqueur orphelin (index sans source) : retiré
 * sans badge. Sentinelle non retrouvée après rendu : groupe en fin de corps.
 *
 * Le rendu se fait hors DOM ; la bulle n'est réécrite (pastilles retirées — RG1,
 * contenu remplacé) qu'une fois le corps prêt. Le `component` est fourni par
 * l'appelant, qui en porte le cycle de vie (load/unload — D6).
 */
export async function renderCitedMessage(
  bubble: HTMLElement,
  content: string,
  citations: ChatCitedResponse,
  app: App,
  component: Component,
  callbacks: CitedMessageCallbacks
): Promise<void> {
  const container = bubble.querySelector<HTMLElement>('.relinkia-chat-bubble-content');
  if (!container || !hasRenderableCitations(citations)) return;

  const inline =
    content.trim() !== '' &&
    !content.includes(SENTINEL_OPEN) &&
    !content.includes(SENTINEL_CLOSE) &&
    isContentConsistent(content, citations);

  const numbers = computeDisplayNumbers(citations, inline ? content : undefined); // D8
  const sourcesByIndex = new Map(citations.sources.map((s) => [s.index, s]));
  const groups = new Map<number, HTMLElement>();

  let markdown: string;
  if (inline) {
    markdown = content.replace(
      MARKER_RUN,
      (_match, lead: string, run: string, eol: string | undefined, offset: number) => {
        const sources = [...new Set([...run.matchAll(MARKER)].map((m) => Number(m[1])))]
          .map((idx) => sourcesByIndex.get(idx))
          .filter((s): s is ChatCitedSource => !!s);
        const before = content.slice(0, offset);
        // Réancrage (sémantique de `parseCitations` de l'API : un marqueur cite le texte
        // qui le précède) : une suite précédée seulement de blancs, retours à la ligne
        // compris, jusqu'au dernier caractère non blanc est posée juste après ce
        // caractère ; sa ligne, devenue vide, est retirée. Exceptions : rien ne précède,
        // ou ligne précédente de bloc de code / tableau / séparateur (syntaxe cassée).
        const lastLine = before.slice(before.lastIndexOf('\n') + 1);
        const reanchor =
          lead.includes('\n') && before.trim() !== '' && !NO_REANCHOR_LINE.test(lastLine);
        const lineEmptied = reanchor && eol !== undefined;
        const after = lineEmptied ? '' : (eol ?? '');
        if (sources.length === 0) {
          // Marqueurs orphelins : retirés, sans badge (ligne vidée retirée elle aussi).
          return reanchor ? lead.slice(0, lead.lastIndexOf('\n') + 1) + after : after;
        }
        const id = groups.size;
        groups.set(id, createBadgeGroup(sources, numbers, callbacks));
        const sentinel = `${SENTINEL_OPEN}${id}${SENTINEL_CLOSE}`;
        // Sentinelle collée à une URL nue (« https://x.org[SOURCE_1] », « www.x.org[SOURCE_1] »,
        // ou suite réancrée après une URL en fin de ligne) : un blanc avant la sentinelle,
        // sinon l'autolien l'absorberait dans son `href`. Ce blanc, comme tout blanc
        // horizontal avant un groupe, est retiré au placement.
        const glued = (reanchor || lead === '') && URL_BEFORE.test(before.slice(-2048));
        if (reanchor) {
          // `before` + sentinelle + retours à la ligne de `lead` (l'indentation de la
          // ligne du marqueur est abandonnée) + reste de la ligne (sauf si vidée).
          return `${glued ? ' ' : ''}${sentinel}${lead.slice(0, lead.lastIndexOf('\n') + 1)}${after}`;
        }
        return `${glued ? ' ' : lead}${sentinel}${after}`;
      }
    );
  } else {
    markdown = content.trim()
      ? stripSourceMarkers(content)
      : citations.segments.map((s) => s.text).join('\n\n');
    const cited = new Set(citations.segments.flatMap((s) => s.citations));
    const sources = citations.sources
      .filter((s) => cited.has(s.index))
      .sort((a, b) => (numbers.get(a.index) ?? 0) - (numbers.get(b.index) ?? 0));
    if (sources.length > 0) groups.set(0, createBadgeGroup(sources, numbers, callbacks));
  }

  const body = createDiv();
  body.className = 'relinkia-chat-cited-body';
  try {
    await MarkdownRenderer.render(app, markdown, body, '', component);
  } catch {
    // Repli : la bulle garde son texte brut et ses pastilles (comme CA3).
    return;
  }
  if (inline) placeBadgeGroups(body, groups);
  // Groupes non placés (sentinelle absorbée par le rendu, ou repli) : fin du corps.
  for (const group of groups.values()) body.appendChild(group);

  // Bascule atomique : RG1 — jamais chips + cité ensemble.
  bubble.querySelector('.relinkia-chat-sources')?.remove();
  container.empty();
  container.removeClass('relinkia-chat-streaming');
  container.addClass('relinkia-chat-cited');
  container.appendChild(body);
  renderSourcesPanel(container, citations, numbers, callbacks);
}

/**
 * Remplace chaque sentinelle du corps rendu par son groupe de badges (retiré de
 * `groups` une fois placé), collé au texte cité (blancs horizontaux qui précèdent
 * retirés). Une sentinelle tombée dans un lien ou du code place le groupe juste
 * APRÈS cet élément (jamais de bouton dans un `<a>` ni dans du code).
 */
function placeBadgeGroups(body: HTMLElement, groups: Map<number, HTMLElement>): void {
  const placed: HTMLElement[] = [];
  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).data.includes(SENTINEL_OPEN)) textNodes.push(node as Text);
  }

  for (const textNode of textNodes) {
    let current: Text = textNode;
    let match = SENTINEL.exec(current.data);
    while (match) {
      const sentinelNode = current.splitText(match.index);
      const rest = sentinelNode.splitText(match[0].length);
      sentinelNode.remove();

      const id = Number(match[1]);
      const group = groups.get(id);
      if (group) {
        groups.delete(id);
        placed.push(group);
        const parent = rest.parentElement;
        const host = parent?.closest('pre') ?? parent?.closest('a, code');
        if (host && body.contains(host)) {
          host.after(group);
        } else {
          current.data = current.data.replace(/[ \t]+$/, '');
          rest.before(group);
        }
      }
      current = rest;
      match = SENTINEL.exec(current.data);
    }
  }
  // Après le placement de TOUS les groupes (les nœuds texte ne sont plus découpés).
  for (const group of placed) bindToNeighbours(group);
}

/**
 * Unité insécable (D9) : enveloppe le groupe, le dernier mot qui le précède (fin du
 * nœud texte précédent, ou élément en ligne précédent — gras, lien, code, unité d'un
 * groupe voisin) et la ponctuation qui le suit dans un `span.relinkia-chat-citation-anchor`.
 * Rien à lier (groupe en tête de bloc suivi d'un mot, groupe entre deux blocs) : inchangé.
 */
function bindToNeighbours(group: HTMLElement): void {
  let prev = group.previousSibling;
  // Nœud texte vidé par le placement (blanc retiré entre un lien et son groupe) : sauté.
  while (prev instanceof Text && prev.data === '') prev = prev.previousSibling;
  let lead: Node | null = null;
  if (prev instanceof Text) {
    const word = /\S+$/.exec(prev.data);
    if (word) lead = word.index > 0 ? prev.splitText(word.index) : prev;
  } else if (prev instanceof HTMLElement && SPLITTABLE_TAGS.has(prev.tagName)) {
    lead = splitLastWord(prev);
  } else if (prev instanceof HTMLElement && WHOLE_TAGS.has(prev.tagName)) {
    lead = prev;
  }
  const next = group.nextSibling;
  let trail: Text | null = null;
  if (next instanceof Text) {
    const punctuation = TRAILING_PUNCTUATION.exec(next.data);
    if (punctuation) {
      if (punctuation[0].length < next.data.length) next.splitText(punctuation[0].length);
      trail = next;
    }
  }
  if (!lead && !trail) return;
  const anchor = createSpan();
  anchor.className = ANCHOR_CLASS;
  group.before(anchor);
  if (lead) anchor.appendChild(lead);
  anchor.appendChild(group);
  if (trail) anchor.appendChild(trail);
}

/**
 * Élément de mise en forme dont le dernier enfant est un texte de plusieurs mots
 * (`<strong>la thèse de Malthus</strong>`) : scindé en `<strong>la thèse de </strong>`
 * + `<strong>Malthus</strong>`, le second (rendu) étant le « dernier mot » de l'unité.
 * Sinon (un seul mot, ou contenu final non textuel) : l'élément entier.
 */
function splitLastWord(el: HTMLElement): HTMLElement {
  const last = el.lastChild;
  if (!(last instanceof Text)) return el;
  const word = /\s(\S+)$/.exec(last.data);
  if (!word) return el;
  const tail = el.cloneNode(false) as HTMLElement;
  tail.appendChild(last.splitText(word.index + 1));
  el.after(tail);
  return tail;
}

/** Groupe inline de badges `[n]` d'un segment (port de `CitationBadge`, numéroté). */
function createBadgeGroup(
  sources: ChatCitedSource[],
  numbers: Map<number, number>,
  callbacks: CitedMessageCallbacks
): HTMLElement {
  const group = createSpan();
  group.className = 'relinkia-chat-citation-group';
  for (const source of sources) {
    const num = numbers.get(source.index) ?? 0;
    const badge = createEl('button');
    badge.type = 'button';
    badge.className = 'relinkia-chat-citation-badge';
    badge.textContent = `[${num}]`;
    badge.setAttribute('aria-label', CITED_LABELS.badgeAriaLabel(num, source.title));
    badge.setAttribute('title', source.title);
    badge.addEventListener('click', () => callbacks.onSourceClick(source));
    group.appendChild(badge);
  }
  return group;
}

/** Panneau « Sources (N notes) » dépliable (port de `SourcesPanel`), trié par numéro. */
function renderSourcesPanel(
  parent: HTMLElement,
  citations: ChatCitedResponse,
  numbers: Map<number, number>,
  callbacks: CitedMessageCallbacks
): void {
  const counts = computeCitationCounts(citations);
  const sources = [...citations.sources].sort(
    (a, b) => (numbers.get(a.index) ?? 0) - (numbers.get(b.index) ?? 0)
  );
  const panel = parent.createDiv({ cls: 'relinkia-chat-cited-sources' });
  const expanded = sources.length <= SOURCES_EXPAND_THRESHOLD;

  const header = panel.createEl('button', {
    cls: 'relinkia-chat-cited-sources-toggle',
    text: CITED_LABELS.sourcesToggle(sources.length),
    attr: { type: 'button', 'aria-expanded': String(expanded) },
  });

  const list = panel.createDiv({ cls: 'relinkia-chat-cited-sources-list' });
  // Replié = classe d'état `relinkia-hidden` de styles.css (RM2 : aucun style en JS).
  list.classList.toggle(HIDDEN_CLASS, !expanded);

  for (const source of sources) {
    const count = counts.get(source.index) ?? 1;
    const item = list.createEl('button', {
      cls: 'relinkia-chat-cited-source-item',
      attr: { type: 'button', title: source.title },
    });
    item.createSpan({
      cls: 'relinkia-chat-cited-source-num',
      text: `[${numbers.get(source.index) ?? 0}]`,
    });
    setIcon(item.createSpan({ cls: 'relinkia-chat-cited-source-icon' }), 'file-text');
    item.createSpan({
      cls: 'relinkia-chat-cited-source-title',
      text: source.title,
    });
    item.createSpan({
      cls: 'relinkia-chat-cited-source-count',
      text: CITED_LABELS.citedCount(count),
    });
    item.addEventListener('click', () => callbacks.onSourceClick(source));
  }

  header.addEventListener('click', () => {
    const isHidden = list.classList.contains(HIDDEN_CLASS);
    list.classList.toggle(HIDDEN_CLASS, !isHidden);
    header.setAttribute('aria-expanded', String(isHidden));
  });
}
