import type { TabRenderer, TabContext } from './tab-renderer';
import type { NoteContextState } from '../types/note-context';
import type {
  VersionsResponse,
  NoteVersionItem,
  NoteVersionContent,
  InsightsResponse,
  InsightItem,
  FreshnessStats,
  RestoreVersionResponse,
} from '../types/api-evolution';
import { reportRejection } from '../utils/report-rejection';
import { getLocale, t } from '../i18n';

/**
 * Renderer complet de l'onglet Évolution (EPIC-OBS-010 — US-006).
 * Affiche 3 sections :
 * - Indicateur de fraîcheur du graphe (CA6)
 * - Historique des versions paginé (CA1-CA3)
 * - Insights temporels (CA4-CA5)
 *
 * DOM vanilla uniquement — pas de React, pas d'import @relinkia/*.
 * Restauration : POST /api/notes/:id/versions/:vNum/restore + forceSyncFile().
 */

/** Extrait le texte brut depuis des nœuds Slate AST (extraction minimale). */
function slateNodesToText(nodes: unknown[]): string {
  const lines: string[] = [];
  for (const node of nodes as Array<{ text?: string; children?: unknown[] }>) {
    if (typeof node.text === 'string') {
      lines.push(node.text);
    } else if (Array.isArray(node.children)) {
      lines.push(slateNodesToText(node.children));
    }
  }
  return lines.filter(Boolean).join('\n');
}

/** Statut d'un insight, traduit (pending, seen) ; un statut inconnu de l'API s'affiche tel quel. */
function insightStatusLabel(status: string): string {
  if (status === 'pending') return t('evolution.insight.status.pending');
  if (status === 'seen') return t('evolution.insight.status.seen');
  return status;
}

export class EvolutionTabRenderer implements TabRenderer {
  private _ctx: TabContext;
  private _container: HTMLElement | null = null;
  private _currentNoteId: string | null = null;
  private _currentVaultPath: string | null = null;

  // DOM refs
  private _versionsList: HTMLElement | null = null;
  private _versionsShowMore: HTMLButtonElement | null = null;
  private _insightsList: HTMLElement | null = null;
  private _freshnessEl: HTMLElement | null = null;

  // State
  private _versionsPage = 1;

  constructor(ctx: TabContext) {
    this._ctx = ctx;
  }

  render(container: HTMLElement): void {
    this._container = container;
    container.empty();
    container.createEl('p', {
      cls: 'relinkia-placeholder',
      text: t('evolution.placeholder'),
    });
  }

  update(state?: unknown): void {
    const s = state as NoteContextState | undefined;
    if (!s) return;

    // États intermédiaires — affichage contextuel
    if (s.status === 'loading') {
      this._renderStatusMessage('loading', t('panel.state.loading'));
      return;
    }
    if (s.status === 'not-connected') {
      this._renderStatusMessage('not-connected', t('panel.state.notConnected'));
      return;
    }
    if (s.status === 'not-synced') {
      this._renderStatusMessage('not-synced', t('panel.state.notSynced'));
      return;
    }
    if (s.status === 'error') {
      const msg =
        'message' in s && typeof s.message === 'string' ? s.message : t('panel.state.loadError');
      this._renderStatusMessage('error', msg);
      return;
    }

    // Placeholder pour no-note / idle
    if (s.status === 'no-note' || s.status === 'idle') {
      if (this._container) {
        this._container.empty();
        this._container.createEl('p', {
          cls: 'relinkia-placeholder',
          text: t('evolution.placeholder'),
        });
      }
      this._currentNoteId = null;
      return;
    }

    if (s.status !== 'loaded' && s.status !== 'extracting') return;
    if (!('noteId' in s) || !s.noteId) return;
    if (s.noteId === this._currentNoteId) return;

    this._currentNoteId = s.noteId;
    this._currentVaultPath = 'vaultPath' in s ? s.vaultPath : null;
    this._versionsPage = 1;
    this._renderView();
    void this._loadAllData(s.noteId);
  }

  destroy(): void {
    this._container = null;
    this._currentNoteId = null;
    this._currentVaultPath = null;
    this._versionsList = null;
    this._versionsShowMore = null;
    this._insightsList = null;
    this._freshnessEl = null;
  }

  // =========================================================
  // === Rendu initial du DOM ===
  // =========================================================

  private _renderView(): void {
    if (!this._container) return;
    this._container.empty();
    const root = this._container.createDiv({ cls: 'relinkia-evolution' });

    // Indicateur de fraîcheur (CA6)
    const freshnessSection = root.createDiv({ cls: 'relinkia-evolution-freshness' });
    this._freshnessEl = freshnessSection.createDiv({ cls: 'relinkia-freshness-badge' });
    this._freshnessEl.textContent = '…';

    // Section Versions (CA1, CA2, CA3)
    const versionsDetails = root.createEl('details', {
      cls: 'relinkia-evolution-section',
      attr: { 'data-section': 'versions', open: '' },
    });
    versionsDetails.createEl('summary', { text: t('evolution.section.versions') });
    const versionsBody = versionsDetails.createDiv({ cls: 'relinkia-evolution-section-body' });
    this._versionsList = versionsBody.createEl('ul', { cls: 'relinkia-versions-list' });
    this._versionsShowMore = versionsBody.createEl('button', {
      cls: 'relinkia-show-more-btn relinkia-hidden',
      text: t('evolution.showMore'),
    });
    this._versionsShowMore.addEventListener('click', () => {
      if (this._currentNoteId) void this._loadMoreVersions(this._currentNoteId);
    });

    // Section Insights (CA4, CA5)
    const insightsDetails = root.createEl('details', {
      cls: 'relinkia-evolution-section',
      attr: { 'data-section': 'insights', open: '' },
    });
    insightsDetails.createEl('summary', { text: t('evolution.section.insights') });
    const insightsBody = insightsDetails.createDiv({ cls: 'relinkia-evolution-section-body' });
    this._insightsList = insightsBody.createEl('ul', { cls: 'relinkia-insights-list' });
  }

  private _renderStatusMessage(status: string, message: string): void {
    if (!this._container) return;
    this._container.empty();
    this._container.createEl('p', {
      cls: `relinkia-placeholder relinkia-status-${status}`,
      text: message,
    });
    // Reset noteId pour forcer re-render quand loaded
    this._currentNoteId = null;
  }

  // =========================================================
  // === Chargement des données ===
  // =========================================================

  private async _loadAllData(noteId: string): Promise<void> {
    await Promise.all([this._loadVersions(noteId, 1), this._loadInsights(), this._loadFreshness()]);
  }

  private async _loadVersions(noteId: string, page: number): Promise<void> {
    if (!this._versionsList) return;
    const api = this._ctx.getApiClient();
    if (!api) return;

    if (page === 1) {
      this._versionsList.empty();
      this._versionsList.createEl('li', { cls: 'relinkia-loading', text: t('common.loading') });
    }

    try {
      const resp = await api.get<VersionsResponse>(
        `notes/${noteId}/versions?page=${page}&limit=10`
      );

      if (page === 1) this._versionsList.empty();

      if (!resp.versions.length && page === 1) {
        this._versionsList.createEl('li', {
          cls: 'relinkia-empty',
          text: t('evolution.versions.empty'),
        });
        this._versionsShowMore?.addClass('relinkia-hidden');
        return;
      }

      for (const version of resp.versions) {
        this._renderVersionItem(this._versionsList, version, noteId);
      }

      this._versionsPage = page;

      if (this._versionsShowMore) {
        if (resp.hasMore) {
          this._versionsShowMore.removeClass('relinkia-hidden');
        } else {
          this._versionsShowMore.addClass('relinkia-hidden');
        }
      }
    } catch {
      if (!this._versionsList) return;
      if (page === 1) {
        this._versionsList.empty();
        this._versionsList.createEl('li', {
          cls: 'relinkia-error',
          text: t('evolution.versions.error'),
        });
      }
    }
  }

  private async _loadMoreVersions(noteId: string): Promise<void> {
    await this._loadVersions(noteId, this._versionsPage + 1);
  }

  private _renderVersionItem(ul: HTMLElement, version: NoteVersionItem, noteId: string): void {
    const li = ul.createEl('li', { cls: 'relinkia-version-item' });

    const header = li.createDiv({ cls: 'relinkia-version-header' });
    header.createEl('span', {
      cls: 'relinkia-version-number',
      text: t('evolution.version.number', { version: version.versionNumber }),
    });
    header.createEl('span', {
      cls: 'relinkia-version-date',
      text: new Date(version.snapshotAt).toLocaleDateString(getLocale(), {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    });
    header.createEl('span', {
      cls: 'relinkia-version-words',
      text: t('evolution.version.words', { count: version.wordCountAfter }),
    });

    // Bouton voir contenu (CA2)
    if (version.hasContent) {
      const expandBtn = header.createEl('button', {
        cls: 'relinkia-version-expand-btn',
        text: t('common.view'),
      });
      const contentEl = li.createDiv({ cls: 'relinkia-version-content relinkia-hidden' });
      expandBtn.addEventListener('click', () => {
        if (contentEl.classList.contains('relinkia-hidden')) {
          contentEl.removeClass('relinkia-hidden');
          void this._loadVersionContent(noteId, version.versionNumber, contentEl);
        } else {
          contentEl.addClass('relinkia-hidden');
        }
      });
    }

    // Bouton restaurer (CA3)
    const restoreBtn = header.createEl('button', {
      cls: 'relinkia-version-restore-btn',
      text: t('evolution.restore'),
    });
    restoreBtn.addEventListener(
      'click',
      () => void this._restoreVersion(noteId, version.versionNumber, li)
    );
  }

  private async _loadVersionContent(
    noteId: string,
    versionNumber: number,
    contentEl: HTMLElement
  ): Promise<void> {
    contentEl.empty();
    contentEl.createEl('p', { cls: 'relinkia-loading', text: t('evolution.content.loading') });

    const api = this._ctx.getApiClient();
    if (!api) return;

    try {
      const resp = await api.get<NoteVersionContent>(`notes/${noteId}/versions/${versionNumber}`);
      contentEl.empty();

      if (!resp.content?.nodes?.length) {
        contentEl.createEl('p', {
          cls: 'relinkia-empty',
          text: t('evolution.content.empty'),
        });
        return;
      }

      const pre = contentEl.createEl('pre', { cls: 'relinkia-version-preview' });
      pre.textContent = slateNodesToText(resp.content.nodes);
    } catch {
      contentEl.empty();
      contentEl.createEl('p', {
        cls: 'relinkia-error',
        text: t('evolution.content.error'),
      });
    }
  }

  private async _restoreVersion(
    noteId: string,
    versionNumber: number,
    itemEl: HTMLElement
  ): Promise<void> {
    const confirmed = window.confirm(t('evolution.restore.confirm', { version: versionNumber }));
    if (!confirmed) return;

    const api = this._ctx.getApiClient();
    if (!api) return;

    const restoreBtn = itemEl.querySelector<HTMLButtonElement>('.relinkia-version-restore-btn');
    if (restoreBtn) {
      restoreBtn.disabled = true;
      restoreBtn.textContent = t('evolution.restoring');
    }

    try {
      await api.post<RestoreVersionResponse>(`notes/${noteId}/versions/${versionNumber}/restore`);

      // Déclenche une re-synchronisation du fichier vault (CA3 — mise à jour locale)
      if (this._currentVaultPath) {
        // Non-bloquant : un échec de re-sync est journalisé sans annuler la restauration
        this._ctx.plugin
          ?.forceSyncFile?.(this._currentVaultPath)
          .catch(reportRejection('re-synchronisation après restauration de version échouée', true));
      }

      if (restoreBtn) {
        restoreBtn.textContent = t('evolution.restored');
        restoreBtn.disabled = true;
      }
    } catch {
      if (restoreBtn) {
        restoreBtn.disabled = false;
        restoreBtn.textContent = t('evolution.restore');
      }
      if (!itemEl.querySelector('.relinkia-restore-error')) {
        itemEl.createEl('p', {
          cls: 'relinkia-error relinkia-restore-error',
          text: t('evolution.restore.error'),
        });
      }
    }
  }

  // =========================================================
  // === Insights ===
  // =========================================================

  private async _loadInsights(): Promise<void> {
    if (!this._insightsList) return;
    const api = this._ctx.getApiClient();
    if (!api) return;

    this._insightsList.empty();
    this._insightsList.createEl('li', { cls: 'relinkia-loading', text: t('common.loading') });

    try {
      const insights = await api.get<InsightsResponse>('insights');
      this._insightsList.empty();

      if (!insights.length) {
        this._insightsList.createEl('li', {
          cls: 'relinkia-empty',
          text: t('evolution.insights.empty'),
        });
        return;
      }

      for (const insight of insights) {
        this._renderInsightItem(this._insightsList, insight);
      }
    } catch {
      if (this._insightsList) {
        this._insightsList.empty();
        this._insightsList.createEl('li', {
          cls: 'relinkia-error',
          text: t('evolution.insights.error'),
        });
      }
    }
  }

  private _renderInsightItem(ul: HTMLElement, insight: InsightItem): void {
    const li = ul.createEl('li', {
      cls: `relinkia-insight-item relinkia-insight-${insight.status}`,
    });
    li.setAttribute('data-insight-id', insight._id);

    li.createEl('span', { cls: 'relinkia-insight-type', text: insight.type });
    li.createEl('span', {
      cls: 'relinkia-insight-status',
      text: insightStatusLabel(insight.status),
    });

    if (insight.status === 'pending') {
      const markBtn = li.createEl('button', {
        cls: 'relinkia-insight-mark-seen-btn',
        text: t('evolution.insight.markSeen'),
      });
      markBtn.addEventListener('click', () => void this._onMarkSeen(insight._id, li));
    }
  }

  private async _onMarkSeen(_insightId: string, itemEl: HTMLElement): Promise<void> {
    const api = this._ctx.getApiClient();
    if (!api) return;

    try {
      await api.post('insights/mark-seen');
      itemEl.querySelector('.relinkia-insight-mark-seen-btn')?.remove();
      itemEl.removeClass('relinkia-insight-pending');
      itemEl.addClass('relinkia-insight-seen');
      const statusEl = itemEl.querySelector('.relinkia-insight-status');
      if (statusEl) statusEl.textContent = insightStatusLabel('seen');
      this._ctx.refreshBadge?.('evolution');
    } catch {
      /* silencieux */
    }
  }

  // =========================================================
  // === Fraîcheur ===
  // =========================================================

  private async _loadFreshness(): Promise<void> {
    if (!this._freshnessEl) return;
    const api = this._ctx.getApiClient();
    if (!api) return;

    try {
      const stats = await api.get<FreshnessStats>('insights/freshness-stats');
      this._freshnessEl.empty();

      if (!stats.hasData) {
        this._freshnessEl.textContent = t('evolution.freshness.empty');
        return;
      }

      this._freshnessEl.createEl('span', {
        cls: 'relinkia-freshness-label',
        text: t('evolution.freshness.label'),
      });
      this._freshnessEl.createEl('span', {
        cls: 'relinkia-freshness-value',
        text: t('evolution.freshness.value', {
          ready: stats.pretes,
          dormant: stats.dormantes,
          total: stats.total,
        }),
      });
    } catch {
      if (this._freshnessEl) this._freshnessEl.textContent = '—';
    }
  }
}
