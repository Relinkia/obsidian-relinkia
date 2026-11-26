import type { TabRenderer, TabContext } from './tab-renderer';
import type { NoteContextState } from '../types/note-context';
import type {
  TensionsResponse,
  StimulateResult,
  SocraticBlockResult,
  AdvocateBlockResult,
  GapBlockResult,
  StimulateStreamEvent,
} from '../types/api-stimuler';
import type { DiscoveryItemFull } from '../types/api-discoveries';
import { patternLabel } from '../types/api-discoveries';
import { reportRejection } from '../utils/report-rejection';
import { t } from '../i18n';
import { aiKeyErrorFromBody, UserFacingAiError } from '../services/ai-key-errors'; // IMP-136

const STIMULATE_EVENT_TYPES: readonly string[] = ['socratic', 'advocate', 'gap', 'done', 'error'];

/** Garde de type pour un événement SSE de stimulation issu de JSON.parse. */
function isStimulateStreamEvent(value: unknown): value is StimulateStreamEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    STIMULATE_EVENT_TYPES.includes(value.type)
  );
}

/**
 * Renderer complet de l'onglet Stimuler (EPIC-OBS-010).
 * Affiche 3 sections repliables :
 * - Tensions (GET /api/notes/:id/tensions)
 * - Découvertes (mini-card meilleure découverte — EPIC-059/US-002, masquée si aucune disponible)
 * - Stimulation (bouton + SSE + cache GET /api/notes/:id/stimulate/cached)
 *
 * DOM vanilla uniquement — pas de React, pas d'import @relinkia/*.
 * SSE via fetch() brut car api.post() ne supporte pas le streaming.
 */
export class StimulerTabRenderer implements TabRenderer {
  private _ctx: TabContext;
  private _container: HTMLElement | null = null;
  private _currentNoteId: string | null = null;
  private _abortController: AbortController | null = null;

  // Section DOM refs
  private _tensionsList: HTMLElement | null = null;
  private _discoverySection: HTMLElement | null = null;
  private _stimulateBtn: HTMLButtonElement | null = null;
  private _stimulateResultEl: HTMLElement | null = null;

  constructor(ctx: TabContext) {
    this._ctx = ctx;
  }

  render(container: HTMLElement): void {
    this._container = container;
    container.empty();
    const placeholder = container.createDiv({ cls: 'relinkia-stimuler-placeholder' });
    placeholder.createEl('p', {
      cls: 'relinkia-placeholder',
      text: t('stimuler.placeholder'),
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
        const placeholder = this._container.createDiv({ cls: 'relinkia-stimuler-placeholder' });
        placeholder.createEl('p', {
          cls: 'relinkia-placeholder',
          text: t('stimuler.placeholder'),
        });
      }
      this._currentNoteId = null;
      return;
    }

    if (s.status !== 'loaded' && s.status !== 'extracting') return;
    if (!('noteId' in s) || !s.noteId) return;
    if (s.noteId === this._currentNoteId) return;

    this._currentNoteId = s.noteId;
    this._renderView();
    this._loadAllData(s.noteId).catch(reportRejection('chargement des données Stimuler échoué'));
  }

  destroy(): void {
    this._abortController?.abort();
    this._abortController = null;
    this._container = null;
    this._currentNoteId = null;
    this._tensionsList = null;
    this._discoverySection = null;
    this._stimulateBtn = null;
    this._stimulateResultEl = null;
  }

  /**
   * Vérifie si l'utilisateur a accès aux Découvertes.
   * Utilise le même pattern de cast que _streamStimulate pour accéder aux settings.
   * US-003 EPIC-062.
   */
  private _hasDecouvertesAccess(): boolean {
    return this._ctx.plugin?.settings?.featureLevel === 'alpha';
  }

  // =========================================================
  // === Rendu initial du DOM ===
  // =========================================================

  private _renderView(): void {
    if (!this._container) return;
    this._container.empty();
    const root = this._container.createDiv({ cls: 'relinkia-stimuler' });

    // Section Tensions
    const tensionsDetails = root.createEl('details', {
      cls: 'relinkia-stimuler-section',
      attr: { 'data-section': 'tensions', open: '' },
    });
    tensionsDetails.createEl('summary', { text: t('stimuler.section.tensions') });
    this._tensionsList = tensionsDetails.createDiv({ cls: 'relinkia-stimuler-section-body' });
    this._tensionsList.createEl('p', { cls: 'relinkia-loading', text: t('common.loading') });

    // Section Stimulation
    const stimulateDetails = root.createEl('details', {
      cls: 'relinkia-stimuler-section',
      attr: { 'data-section': 'stimulate', open: '' },
    });
    stimulateDetails.createEl('summary', { text: t('stimuler.section.stimulate') });
    const stimulateBody = stimulateDetails.createDiv({ cls: 'relinkia-stimuler-section-body' });
    this._stimulateBtn = stimulateBody.createEl('button', {
      cls: 'relinkia-stimulate-btn',
      text: t('stimuler.stimulate'),
    });
    this._stimulateBtn.addEventListener('click', () => {
      this._onStimulateClick().catch(reportRejection('stimulation de la note échouée', true));
    });
    this._stimulateResultEl = stimulateBody.createDiv({
      cls: 'relinkia-stimulate-result relinkia-hidden',
    });

    // Section Découvertes — mini-card meilleure découverte (US-002 EPIC-059), masquée par défaut
    this._discoverySection = root.createDiv({
      cls: 'relinkia-stimuler-discovery relinkia-hidden',
    });
  }

  private _renderStatusMessage(status: string, message: string): void {
    if (!this._container) return;
    this._container.empty();
    const wrapper = this._container.createDiv({ cls: 'relinkia-stimuler-placeholder' });
    wrapper.createEl('p', {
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
    const hasTensions = await this._loadTensions(noteId);
    await Promise.all([
      this._loadDiscovery(noteId, hasTensions),
      this._loadCachedStimulate(noteId),
    ]);
  }

  private async _loadTensions(noteId: string): Promise<boolean> {
    if (!this._tensionsList) return false;
    const api = this._ctx.getApiClient();
    if (!api) return false;
    try {
      const resp = await api.get<TensionsResponse>(`notes/${noteId}/tensions`);
      this._tensionsList.empty();
      if (!resp.items.length) {
        this._tensionsList.createEl('p', {
          cls: 'relinkia-empty',
          text: t('stimuler.tensions.empty'),
        });
        return false;
      }
      const ul = this._tensionsList.createEl('ul', { cls: 'relinkia-tensions-list' });
      for (const tension of resp.items) {
        const li = ul.createEl('li', { cls: 'relinkia-tension-item' });
        li.createEl('span', { text: tension.excerpt });
      }
      return true;
    } catch {
      if (!this._tensionsList) return false;
      this._tensionsList.empty();
      this._tensionsList.createEl('p', {
        cls: 'relinkia-error',
        text: t('stimuler.tensions.error'),
      });
      return false;
    }
  }

  private async _loadDiscovery(noteId: string, hasTensions: boolean): Promise<void> {
    if (!this._hasDecouvertesAccess()) return; // US-003 EPIC-062 — masquage total pour non-alpha
    if (!this._discoverySection) return;
    const api = this._ctx.getApiClient();
    if (!api) return;
    try {
      const items = await api.get<DiscoveryItemFull[]>(
        `discoveries?noteId=${noteId}&status=new&limit=10`
      );
      const EXCLUDED = hasTensions
        ? ['tension_precoce', 'contradiction_inapercue', 'rappel_tension']
        : [];
      const filtered = items.filter((d) => !EXCLUDED.includes(d.patternType));
      if (!filtered.length) return; // CA3 : section reste masquée
      const best = filtered.reduce(
        (prev, cur) => ((cur.relevanceScore ?? 0) > (prev.relevanceScore ?? 0) ? cur : prev),
        filtered[0]
      );
      this._renderDiscoveryCard(best);
    } catch {
      // Silencieux — section reste masquée (CA3)
    }
  }

  private _renderDiscoveryCard(item: DiscoveryItemFull): void {
    if (!this._discoverySection) return;
    this._discoverySection.empty();

    // Type de pattern (CA1)
    this._discoverySection.createEl('span', {
      cls: 'relinkia-stimuler-discovery-pattern',
      text: patternLabel(item.patternType),
    });

    // Narrative tronquée à ~120 caractères (CA1)
    const narrative =
      item.narrative.length > 120 ? `${item.narrative.slice(0, 120)}…` : item.narrative;
    this._discoverySection.createEl('p', {
      cls: 'relinkia-stimuler-discovery-narrative',
      text: narrative,
    });

    // Bouton vers la vue Découvertes indépendante (CA2)
    const btn = this._discoverySection.createEl('button', {
      cls: 'relinkia-stimuler-discovery-btn',
      text: t('stimuler.discovery.see'),
    });
    btn.addEventListener('click', () => {
      this._ctx.openDecouvertesView();
    });

    // Afficher la section (CA3 : reste masquée si on ne passe pas par ici)
    this._discoverySection.removeClass('relinkia-hidden');
  }

  private async _loadCachedStimulate(noteId: string): Promise<void> {
    const api = this._ctx.getApiClient();
    if (!api) return;
    try {
      const resp = await api.get<StimulateResult>(`notes/${noteId}/stimulate/cached`);
      this._renderStimulateResult(resp);
    } catch {
      // 404 = pas de cache, autres erreurs = silencieux
    }
  }

  // =========================================================
  // === Stimulation SSE ===
  // =========================================================

  private async _onStimulateClick(): Promise<void> {
    if (!this._stimulateBtn || !this._currentNoteId) return;

    this._abortController?.abort();
    this._abortController = new AbortController();

    this._stimulateBtn.disabled = true;
    this._stimulateBtn.textContent = t('stimuler.stimulating');

    if (this._stimulateResultEl) {
      this._stimulateResultEl.empty();
      this._stimulateResultEl.removeClass('relinkia-hidden');
      this._stimulateResultEl.createEl('p', {
        cls: 'relinkia-loading',
        text: t('stimuler.analyzing'),
      });
    }

    try {
      const result = await this._streamStimulate(this._currentNoteId, this._abortController.signal);
      this._renderStimulateResult(result);
    } catch (err) {
      if (this._stimulateResultEl) {
        this._stimulateResultEl.empty();
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? t('stimuler.cancelled')
            : err instanceof UserFacingAiError
              ? err.message
              : t('stimuler.error');
        this._stimulateResultEl.createEl('p', { cls: 'relinkia-error', text: msg });
      }
    } finally {
      if (this._stimulateBtn) {
        this._stimulateBtn.disabled = false;
        this._stimulateBtn.textContent = t('stimuler.stimulate');
      }
    }
  }

  private async _streamStimulate(noteId: string, signal: AbortSignal): Promise<StimulateResult> {
    const settings = this._ctx.plugin?.settings;
    const serverUrl = (settings?.serverUrl ?? '').replace(/\/$/, '');
    const token: string = settings?.accessToken ?? '';

    const resp = await fetch(`${serverUrl}/notes/${noteId}/stimulate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      signal,
    });

    if (!resp.ok) {
      // IMP-136 (CA9) — clé personnelle absente/refusée, plafond anti-abus : cause nommée
      const body: unknown = await resp.json().catch(() => null);
      const keyMessage = aiKeyErrorFromBody(body);
      throw keyMessage ? new UserFacingAiError(keyMessage) : new Error(`HTTP ${resp.status}`);
    }
    if (!resp.body) throw new Error('No response body');

    const result: StimulateResult = { socratic: null, advocate: null, gap: null, creditsUsed: 0 };
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        try {
          const event: unknown = JSON.parse(raw);
          if (!isStimulateStreamEvent(event)) continue;
          // IMP-136 (CA9) — erreur de clé personnelle pendant le flux : cause nommée
          const keyMessage = event.type === 'error' ? aiKeyErrorFromBody(event) : null;
          if (keyMessage) throw new UserFacingAiError(keyMessage);
          this._processStimulateEvent(event, result);
        } catch (err) {
          if (err instanceof UserFacingAiError) throw err;
          // Malformed event — skip
        }
      }
    }

    return result;
  }

  private _processStimulateEvent(event: StimulateStreamEvent, result: StimulateResult): void {
    if (event.type === 'done' || event.type === 'error') return;
    if (event.type === 'socratic' && event.data) {
      result.socratic = event.data as SocraticBlockResult;
    } else if (event.type === 'advocate' && event.data) {
      result.advocate = event.data as AdvocateBlockResult;
    } else if (event.type === 'gap' && event.data) {
      result.gap = event.data as GapBlockResult;
    }
    this._renderStimulateResult(result);
  }

  // =========================================================
  // === Rendu des résultats ===
  // =========================================================

  private _renderStimulateResult(result: StimulateResult): void {
    if (!this._stimulateResultEl) return;
    this._stimulateResultEl.empty();
    this._stimulateResultEl.removeClass('relinkia-hidden');

    if (result.socratic) {
      const block = this._stimulateResultEl.createDiv({ cls: 'relinkia-stimulate-block' });
      block.createEl('h4', { text: t('stimuler.block.socratic') });
      block.createEl('p', { text: result.socratic.question });
      if (result.socratic.verbatimQuote) {
        block.createEl('blockquote', { text: result.socratic.verbatimQuote });
      }
    }

    if (result.advocate) {
      const block = this._stimulateResultEl.createDiv({ cls: 'relinkia-stimulate-block' });
      block.createEl('h4', { text: t('stimuler.block.advocate') });
      block.createEl('p', { text: result.advocate.counterArgument });
    }

    if (result.gap) {
      const block = this._stimulateResultEl.createDiv({ cls: 'relinkia-stimulate-block' });
      block.createEl('h4', { text: t('stimuler.block.gap') });
      const ul = block.createEl('ul');
      for (const g of result.gap.gaps) {
        ul.createEl('li', { text: g });
      }
    }

    if (!result.socratic && !result.advocate && !result.gap) {
      this._stimulateResultEl.createEl('p', {
        cls: 'relinkia-empty',
        text: t('stimuler.empty'),
      });
    }
  }
}
