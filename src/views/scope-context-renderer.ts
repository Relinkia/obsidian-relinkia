import type { TabContext, TabRenderer } from './tab-renderer';
import type { NoteContextState } from '../types/note-context';
import { ScopeContextService } from '../services/scope-context-service';
import type { CanonicalDocItem, DecisionListItem } from '../types/api-scope';
import { t, type PlainKey } from '../i18n';

/**
 * Renderer pour l'onglet Scope (5e onglet du panneau IA).
 * Affiche les docs canoniques et décisions rattachés au scope de la note active.
 * EPIC-076 — US-076-004
 */
export class ScopeContextRenderer implements TabRenderer {
  private _container: HTMLElement | null = null;
  private _currentNoteId: string | undefined = undefined;
  private _currentDocKey: string | null = null;
  private _scopeService: ScopeContextService | null = null;

  constructor(private readonly ctx: TabContext) {}

  render(container: HTMLElement): void {
    this._container = container;
    container.empty();
    this._showStatus('idle');
  }

  update(state?: unknown): void {
    const s = state as NoteContextState | undefined;
    if (!s) return;

    switch (s.status) {
      case 'loaded':
      case 'extracting': {
        const noteId = s.noteId;
        if (noteId === this._currentNoteId) return;
        this._currentNoteId = noteId;
        this._currentDocKey = null;
        void this._loadScopeData(noteId);
        break;
      }
      case 'loading':
        this._showStatus('loading');
        break;
      case 'no-note':
        this._showStatus('no-note');
        break;
      case 'not-connected':
        this._showStatus('not-connected');
        break;
      case 'not-synced':
        this._showStatus('not-synced');
        break;
      case 'error':
        this._showStatus('error');
        break;
      case 'idle':
        this._showStatus('idle');
        break;
    }
  }

  destroy(): void {
    this._container = null;
    this._scopeService = null;
    this._currentNoteId = undefined;
    this._currentDocKey = null;
  }

  private _getService(): ScopeContextService | null {
    const api = this.ctx.getApiClient();
    if (!api) return null;
    if (!this._scopeService) {
      this._scopeService = new ScopeContextService(api);
    }
    return this._scopeService;
  }

  private async _loadScopeData(noteId: string): Promise<void> {
    const container = this._container;
    if (!container) return;

    const service = this._getService();
    if (!service) {
      this._showStatus('not-connected');
      return;
    }

    this._showStatus('loading');

    try {
      const { scope, docKey } = await service.getNoteCanonicalInfo(noteId);

      // Guard: note might have changed while awaiting
      if (this._currentNoteId !== noteId || !this._container) return;

      this._currentDocKey = docKey;

      if (!scope) {
        this._showStatus('no-scope');
        return;
      }

      const signal = this.ctx.getCurrentNoteTitle();
      const [context, decisions] = await Promise.all([
        service.getScopeContext(scope, signal || undefined),
        service.getScopeDecisions(scope),
      ]);

      // Guard again after both requests
      if (this._currentNoteId !== noteId || !this._container) return;

      const successorDocKey = docKey
        ? (context.canonicalDocs.find((d) => d.docKey === docKey)?.supersededBy ?? null)
        : null;
      const successorTitle = successorDocKey
        ? (context.canonicalDocs.find((d) => d.docKey === successorDocKey)?.title ?? null)
        : null;

      this._renderScopeView(
        scope,
        context.scope.noteCount,
        context.scope.decisionCount,
        context.canonicalDocs.filter((d) => !d.isDecision).slice(0, 10),
        decisions.slice(0, 10),
        docKey,
        successorDocKey,
        successorTitle
      );
    } catch {
      if (this._currentNoteId === noteId && this._container) {
        this._showStatus('error');
      }
    }
  }

  private _renderScopeView(
    scope: string,
    noteCount: number,
    decisionCount: number,
    docs: CanonicalDocItem[],
    decisions: DecisionListItem[],
    docKey: string | null,
    successorDocKey: string | null,
    successorTitle: string | null
  ): void {
    const container = this._container;
    if (!container) return;
    container.empty();

    const root = container.createDiv({ cls: 'relinkia-scope-panel' });

    // CA4/CA5 — Statut de cette note
    const statusSection = root.createEl('section', { cls: 'relinkia-note-status' });
    statusSection.createEl('h4', {
      cls: 'relinkia-note-status-title',
      text: t('scope.noteStatus.title'),
    });
    if (!docKey) {
      statusSection.createEl('p', {
        cls: 'relinkia-placeholder',
        text: t('scope.noteStatus.noDoc'),
      });
    } else if (successorDocKey) {
      const msg = statusSection.createDiv({ cls: 'relinkia-note-status-superseded' });
      msg.createEl('span', { text: t('scope.noteStatus.supersededBy') });
      const link = msg.createEl('button', {
        cls: 'relinkia-note-status-link',
        text: successorTitle ?? successorDocKey,
      });
      link.addEventListener('click', () => {
        const titleToOpen = successorTitle ?? successorDocKey;
        try {
          void this.ctx.plugin.app.workspace.openLinkText(titleToOpen, '', false);
        } catch {
          // CA5 — Note successeur non disponible localement
          msg.empty();
          msg.createEl('span', { text: t('scope.noteStatus.successorUnavailable') });
          msg.createEl('a', {
            href: `https://app.relinkia.com/scope/${scope}/${successorDocKey}`,
            text: t('common.openInRelinkia'),
          });
        }
      });
    } else {
      statusSection.createEl('p', {
        cls: 'relinkia-note-status-active',
        text: t('scope.noteStatus.active'),
      });
    }

    // CA3 — Compteurs scope
    const header = root.createDiv({ cls: 'relinkia-scope-header' });
    header.createEl('h3', { cls: 'relinkia-scope-title', text: scope });
    const counters = header.createDiv({ cls: 'relinkia-scope-counters' });
    counters.createEl('span', {
      cls: 'relinkia-scope-counter',
      text: t('common.noteCount', { count: noteCount }),
    });
    counters.createEl('span', {
      cls: 'relinkia-scope-counter',
      text: t('scope.decisionCount', { count: decisionCount }),
    });

    // CA1 — Docs canoniques
    const docsSection = root.createEl('details', { cls: 'relinkia-scope-section' });
    docsSection.setAttribute('open', '');
    docsSection.createEl('summary', {
      cls: 'relinkia-scope-section-title',
      text: t('scope.section.docs'),
    });

    if (docs.length === 0) {
      // CA5 — état vide
      docsSection.createEl('p', {
        cls: 'relinkia-placeholder',
        text: t('scope.docs.empty'),
      });
    } else {
      const docsList = docsSection.createEl('ul', { cls: 'relinkia-scope-docs-list' });
      for (const doc of docs) {
        this._renderDocItem(docsList, doc);
      }
    }

    // CA2 — Décisions
    const decisionsSection = root.createEl('details', { cls: 'relinkia-scope-section' });
    decisionsSection.setAttribute('open', '');
    decisionsSection.createEl('summary', {
      cls: 'relinkia-scope-section-title',
      text: t('scope.section.decisions'),
    });

    if (decisions.length === 0) {
      decisionsSection.createEl('p', {
        cls: 'relinkia-placeholder',
        text: t('scope.decisions.empty'),
      });
    } else {
      const decisionsList = decisionsSection.createEl('ul', {
        cls: 'relinkia-scope-decisions-list',
      });
      for (const decision of decisions) {
        this._renderDecisionItem(decisionsList, decision);
      }
    }
  }

  // CA4 — Clic doc canonique
  private _renderDocItem(parent: HTMLElement, doc: CanonicalDocItem): void {
    const li = parent.createEl('li', { cls: 'relinkia-scope-doc-item' });
    const btn = li.createEl('button', { cls: 'relinkia-scope-doc-btn' });

    const titleRow = btn.createDiv({ cls: 'relinkia-scope-doc-title-row' });
    const titleEl = titleRow.createEl('span', {
      cls: 'relinkia-scope-doc-title',
      text: doc.title,
    });
    if (doc.supersededBy) {
      titleEl.addClass('relinkia-superseded');
      titleRow.createEl('span', {
        cls: 'relinkia-badge relinkia-badge--superseded',
        text: t('scope.badge.supersededDoc'),
      });
    }
    btn.createEl('code', { cls: 'relinkia-scope-doc-key', text: doc.docKey });

    btn.addEventListener('click', () => {
      // CA4 — ouvrir dans le vault
      try {
        void this.ctx.plugin.app.workspace.openLinkText(doc.title, '', false);
      } catch {
        // Fallback — message inline (doc sans correspondance vault)
        parent.empty();
        const msg = parent.createDiv({ cls: 'relinkia-scope-doc-fallback' });
        msg.createEl('p', { text: t('scope.doc.notFound') });
        msg.createEl('a', {
          href: `https://app.relinkia.com/notes/${doc.docKey}`,
          text: t('common.openInRelinkia'),
        });
      }
    });
  }

  private _renderDecisionItem(parent: HTMLElement, decision: DecisionListItem): void {
    const li = parent.createEl('li', { cls: 'relinkia-scope-decision-item' });
    const row = li.createDiv({ cls: 'relinkia-scope-decision-row' });
    const titleEl = row.createEl('span', {
      cls: 'relinkia-scope-decision-title',
      text: decision.title || decision.decisionKey,
    });
    if (decision.isSuperseded) {
      titleEl.addClass('relinkia-superseded');
      // CA2 — badge supersession visuel
      row.createEl('span', {
        cls: 'relinkia-badge relinkia-badge--superseded',
        text: t('scope.badge.supersededDecision'),
      });
    }
    li.createEl('code', { cls: 'relinkia-scope-decision-key', text: decision.decisionKey });
  }

  private _showStatus(status: string): void {
    const container = this._container;
    if (!container) return;
    container.empty();

    // Table de CLÉS traduites à l'affichage (OBJ-8) ; `idle` n'affiche rien.
    const messageKeys: Record<string, PlainKey> = {
      loading: 'common.loading',
      'no-note': 'scope.status.noNote',
      'not-connected': 'scope.status.notConnected',
      'not-synced': 'scope.status.notSynced',
      'no-scope': 'scope.status.noScope',
      error: 'panel.state.loadError',
    };

    const key = messageKeys[status];
    const text = key ? t(key) : '';
    if (text) {
      container.createEl('p', {
        cls: `relinkia-placeholder relinkia-status-${status}`,
        text,
      });
    }
  }
}
