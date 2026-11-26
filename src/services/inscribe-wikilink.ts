import { MarkdownView, type App, type TFile } from 'obsidian';

/**
 * IMP-118 — action « Inscrire dans la note » (vault-first, SPIKE-125).
 * Écrit un wikilink vers la cible dans le fichier de la note, à la demande explicite de
 * l'utilisateur ; la synchronisation habituelle promeut ensuite le lien (il devient « dans la
 * note »). Aucune écriture automatique dans le vault.
 *
 * Passe 2 (décision PO D-OBJ1, 2026-10-06) : le lien vise le VRAI fichier de la cible, généré par
 * l'API Obsidian (`metadataCache.fileToLinktext`), et l'action n'est proposée que si la note
 * cible existe dans le vault. Un `[[Titre Relinkia]]` écrit à la main serait un lien mort dans
 * Obsidian quand le titre (H1) diffère du nom de fichier : cliquer dessus créerait une note
 * homonyme qui capterait ensuite la résolution côté API (CHALLENGE IMP-118 OBJ-1).
 * `fileToLinktext` plutôt que `fileManager.generateMarkdownLink` : ce dernier suit le réglage
 * « Use [[Wikilinks]] » et peut produire un lien Markdown `[x](chemin.md)` que la sync ne parse
 * pas comme wikilink.
 */

/** Caractères qui casseraient la syntaxe wikilink : refus explicite plutôt qu'un lien faux. */
const FORBIDDEN_LINKTEXT = /[[\]|#^]/;

export function isInscribableTitle(title: string): boolean {
  return title.trim().length > 0 && !FORBIDDEN_LINKTEXT.test(title);
}

/** Suffixe à ajouter en fin de contenu pour inscrire `[[linktext]]` sur sa propre ligne (pure). */
export function wikilinkSuffix(content: string, linktext: string): string {
  const link = `[[${linktext}]]`;
  if (content.length === 0) return `${link}\n`;
  if (content.endsWith('\n\n')) return `${link}\n`;
  if (content.endsWith('\n')) return `\n${link}\n`;
  return `\n\n${link}\n`;
}

/**
 * Normalisation de titre de l'API (copie de `apps/api/.../normalize-title.ts` : le plugin
 * n'importe pas `@relinkia/*`). Sert à prévoir si la sync résoudra le lien inscrit.
 */
export function normalizeTitleLikeApi(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function vaultFile(app: App, path: string | null | undefined): TFile | null {
  if (!path) return null;
  const file = app.vault.getAbstractFileByPath(path) as (TFile & { extension?: string }) | null;
  return file && typeof file.extension === 'string' ? file : null; // un dossier n'a pas d'extension
}

export interface InscriptionTarget {
  source: TFile;
  target: TFile;
  /** Texte du lien généré par Obsidian (nom de fichier, chemin si ambigu). */
  linktext: string;
  /**
   * La sync Relinkia résoudra-t-elle ce lien vers la cible ? (résolution par titre normalisé :
   * vrai si le texte du lien correspond au titre Relinkia de la cible). Faux → le lien est inscrit
   * et résolu dans Obsidian, mais reste « Hors note » côté Relinkia (aucune perte : R3b).
   */
  promotable: boolean;
}

/**
 * Cible d'inscription, ou null si l'action ne doit pas être proposée : note source ou note
 * cible absente du vault (D-OBJ1), ou texte de lien non inscriptible.
 */
export function resolveInscriptionTarget(
  app: App,
  sourcePath: string | null | undefined,
  targetPath: string | null | undefined,
  targetTitle: string
): InscriptionTarget | null {
  const source = vaultFile(app, sourcePath);
  const target = vaultFile(app, targetPath);
  if (!source || !target) return null;
  const linktext = app.metadataCache.fileToLinktext(target, source.path, true);
  if (!isInscribableTitle(linktext)) return null;
  return {
    source,
    target,
    linktext,
    promotable: normalizeTitleLikeApi(linktext) === normalizeTitleLikeApi(targetTitle),
  };
}

/** Le fichier source contient-il déjà un lien (résolu par Obsidian) vers la cible ? */
function alreadyLinked(app: App, source: TFile, target: TFile): boolean {
  const cache = app.metadataCache.getFileCache(source);
  const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? [])];
  return refs.some(
    (ref) =>
      app.metadataCache.getFirstLinkpathDest(ref.link.split('#')[0], source.path)?.path ===
      target.path
  );
}

export type InscribeOutcome = 'editor' | 'file' | 'already-present';

/**
 * Inscrit `[[linktext]]` dans la note source sans perdre l'édition en cours :
 * - déjà lié (cache de liens d'Obsidian : insensible à la casse, hors blocs de code) → rien ;
 * - note ouverte dans un éditeur Markdown → insertion via l'API Editor (le texte non encore
 *   sauvegardé est conservé ; l'autosave Obsidian écrit le tout) ;
 * - note ouverte dans une vue NON Markdown (Kanban, Excalidraw…) → refus : la vue réécrirait son
 *   propre tampon par-dessus l'inscription (passe 2, OBJ-9) ;
 * - sinon → `vault.process` (lecture-modification-écriture atomique côté Obsidian).
 */
export async function inscribeWikilink(
  app: App,
  inscription: InscriptionTarget
): Promise<InscribeOutcome> {
  const { source, target, linktext } = inscription;
  if (alreadyLinked(app, source, target)) return 'already-present';
  const link = `[[${linktext}]]`;

  const viewsOnFile: unknown[] = [];
  app.workspace.iterateAllLeaves((leaf) => {
    const view = leaf.view as { file?: { path?: string } | null } | null;
    if (view?.file?.path === source.path) viewsOnFile.push(view);
  });
  const markdownView = viewsOnFile.find((v): v is MarkdownView => v instanceof MarkdownView);
  if (viewsOnFile.length > 0 && !markdownView) {
    throw new Error(
      "la note est ouverte dans une vue qui n'est pas l'éditeur Markdown : fermez-la ou passez en mode Markdown"
    );
  }

  if (markdownView) {
    const editor = markdownView.editor;
    const current = editor.getValue();
    if (current.includes(link)) return 'already-present';
    const lastLine = editor.lastLine();
    editor.replaceRange(wikilinkSuffix(current, linktext), {
      line: lastLine,
      ch: editor.getLine(lastLine).length,
    });
    return 'editor';
  }

  let alreadyPresent = false;
  await app.vault.process(source, (data) => {
    if (data.includes(link)) {
      alreadyPresent = true;
      return data;
    }
    return data + wikilinkSuffix(data, linktext);
  });
  return alreadyPresent ? 'already-present' : 'file';
}
