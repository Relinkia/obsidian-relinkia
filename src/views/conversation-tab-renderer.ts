import { setIcon, Notice, Modal, Component } from 'obsidian';
import type { TabRenderer, TabContext } from './tab-renderer';
import { ChatStreamService } from '../services/chat-stream-service';
import {
  renderChatView,
  renderChatNotConnected,
  renderChatPlaceholder,
  appendChatBubble,
  createStreamingBubble,
  renderSourceChips,
  scrollToBottom,
} from './chat-renderer';
import type { ChatViewElements, ChatViewCallbacks } from './chat-renderer';
import { renderCitedMessage, hasRenderableCitations, CITED_LABELS } from './cited-message-renderer';
import { renderConversationList } from './conversation-list-renderer';
import type { ConversationListItem } from './conversation-list-renderer';
import { StreamingMessageRenderer } from './streaming-message-renderer';
import type { ChatMessage, StreamChatSource } from '../types/chat-stream';
import type { ChatCitedResponse, ChatCitedSource } from '../types/chat-citations';
import type { ConceptLensUpdatedPayload } from '../types/realtime';
import type { UserMeResponse } from '../types/settings';
import { reportRejection } from '../utils/report-rejection';
import { t, getLocale } from '../i18n';
import { resolveAiOutputLanguage } from '../utils/ai-output-language';
import { buildChatHistory } from '../utils/chat-history';
import type { AiLanguageChoice } from '../utils/ai-output-language';

/**
 * Renderer de l'onglet Conversation (ex-Assistant).
 * Contient toute la logique chat, streaming, mode graphe, historique.
 * EPIC-OBS-010 — TS-001
 */
export class ConversationTabRenderer implements TabRenderer {
  private ctx: TabContext;
  private container: HTMLElement | null = null;

  // --- Chat state ---
  private chatStreamService: ChatStreamService | null = null;
  private chatElements: ChatViewElements | null = null;
  private chatCallbacks: ChatViewCallbacks | null = null;
  private chatMessages: ChatMessage[] = [];
  private currentAbortController: AbortController | null = null;
  private isStreaming = false;
  private isAnalysisPending = false;
  private analysisIndicatorEl: HTMLElement | null = null;
  private streamCounter = 0;
  private currentStreamId = 0;
  private activeRenderer: StreamingMessageRenderer | null = null;
  // US-001 EPIC-OBS-011 (D6) — Component parent des rendus Markdown cités de la
  // conversation affichée. Déchargé à chaque changement de conversation
  // (loadConversation, backToChat, nouvelle conversation) et à destroy().
  private citedComponent: Component | null = null;
  private conversationId: string | null = null;
  private forceNewConversation = false;

  // --- Mode graphe ---
  private isGraphMode = false;
  private graphModeBannerEl: HTMLElement | null = null;

  // --- Cache concept-lens (BUG-008) ---
  private conceptLensCache: ConceptLensUpdatedPayload | null = null;

  // --- Dropdown overlay (CA1) ---
  private dropdownOverlay: HTMLElement | null = null;
  private dropdownClickOutsideHandler: ((e: MouseEvent) => void) | null = null;

  // --- Langue (US-002 EPIC-OBS-010 ; IMP-130 : auto = langue de l'interface) ---
  private outputLanguage: AiLanguageChoice = 'auto';
  private languageSwitchEl: HTMLElement | null = null;
  // IMP-131 — un choix fait dans la session l'emporte sur la préférence relue du serveur
  // (relecture tardive, ou sauvegarde échouée puis nouveau rendu de l'onglet).
  private languageChosenInSession = false;

  constructor(ctx: TabContext) {
    this.ctx = ctx;
  }

  render(container: HTMLElement): void {
    this.container = container;
    this.initChat();
  }

  /**
   * Appelé par l'orchestrateur quand la note active change.
   * Réinitialise le chat si pas en train d'afficher l'historique.
   */
  update(_state?: unknown): void {
    // L'orchestrateur appelle cette méthode lors d'un changement de note.
    // La logique fine (resetChat vs showHistory) est gérée via notifyNoteChange().
  }

  destroy(): void {
    this.closeConversationsDropdown();
    this.currentAbortController?.abort();
    this.currentAbortController = null;
    this.activeRenderer?.destroy();
    this.activeRenderer = null;
    this.releaseCitedComponent();
    this.chatStreamService = null;
    this.chatElements = null;
    this.chatMessages = [];
    this.isStreaming = false;
    this.isAnalysisPending = false;
    this.analysisIndicatorEl = null;
    this.conversationId = null;
    this.isGraphMode = false;
    this.graphModeBannerEl = null;
    this.conceptLensCache = null;
    this.languageSwitchEl = null;
  }

  // =========================================================
  // === API publique — appelée par AIPanelView ===
  // =========================================================

  /**
   * Injecte un message assistant (plan M3) dans le chat.
   * Bascule l'onglet conversation via l'orchestrateur avant l'appel.
   * @see US-012 EPIC-OBS-009
   */
  injectM3Plan(content: string): void {
    if (!this.chatElements) return;
    const message: ChatMessage = { role: 'assistant', content };
    this.chatMessages.push(message);
    appendChatBubble(this.chatElements.messagesContainer, message);
    scrollToBottom(this.chatElements.messagesContainer);
  }

  /**
   * Rejoue le cache concept-lens vers GraphView avec reset complet.
   * Appelé par plugin.onM1Activated.
   */
  replayConceptLensToGraph(): void {
    if (!this.conceptLensCache || this.conceptLensCache.conceptNodes.length === 0) return;
    this.ctx.plugin.onWorkbenchEvent?.({
      type: 'concept_lens',
      resetConceptLens: true,
      conceptLensPayload: this.conceptLensCache,
    });
    this.replayNotesLensToGraph();
  }

  /**
   * Active ou désactive le mode graphe.
   * Appelé par l'orchestrateur depuis activeLeafHandler et graphViewClosedHandler.
   */
  setGraphMode(active: boolean): void {
    if (active === this.isGraphMode) return;
    this.isGraphMode = active;
    this.renderGraphModeBanner();
    if (this.dropdownOverlay) {
      void this.loadConversationsForDropdown();
    }
  }

  /**
   * Notifie le renderer d'un changement de note active.
   * Réinitialise le chat. La langue effective du mode auto (langue de l'interface, IMP-130)
   * ne dépend pas de la note : rien à recharger.
   */
  notifyNoteChange(): void {
    this.closeConversationsDropdown();
    this.resetChat();
  }

  /**
   * Rafraîchit le label du bandeau mode graphe (M1/M2/M3).
   * Appelé par plugin.onWorkbenchGraphModeChanged.
   */
  refreshGraphModeBanner(): void {
    this.renderGraphModeBanner();
  }

  // =========================================================
  // === Chat initialisation ===
  // =========================================================

  private initChat(): void {
    const container = this.container;
    if (!container) return;

    const plugin = this.ctx.plugin;

    if (!plugin.apiClient || !plugin.settings.accessToken) {
      renderChatNotConnected(container);
      return;
    }

    this.chatStreamService = new ChatStreamService({
      getBaseUrl: () => plugin.settings.serverUrl,
      getToken: () => plugin.settings.accessToken,
      getRefreshToken: () => plugin.settings.refreshToken,
      onTokenRefreshed: (accessToken, refreshToken) => {
        plugin.settings.accessToken = accessToken;
        plugin.settings.refreshToken = refreshToken;
        plugin.saveSettings().catch(reportRejection('sauvegarde des jetons rafraîchis échouée'));
      },
      onUnauthorized: () => {
        plugin.settings.accessToken = null;
        plugin.settings.refreshToken = null;
        plugin
          .saveSettings()
          .catch(reportRejection("sauvegarde de l'effacement des jetons échouée"));
      },
    });

    this.chatCallbacks = {
      onSend: (message) => this.handleSendMessage(message),
      onNewConversation: () => {
        this.forceNewConversation = true;
        this.resetChat();
      },
      onStop: () => this.handleStopStream(),
      onShowHistory: () => this.openConversationsDropdown(),
      onArchive: () => void this.archiveCurrentConversation(),
      onSettings: () => this.openPluginSettings(),
      onExport: () => void this.exportConversationToMarkdown(),
    };
    this.chatElements = renderChatView(container, this.chatCallbacks);
    this.renderLanguageSwitch();
    this.renderGraphModeBanner();
    this.renderAnalysisIndicator();
    void this.loadLanguagePreference();
  }

  // =========================================================
  // === Streaming ===
  // =========================================================

  private handleSendMessage(message: string): void {
    if (!this.chatStreamService || !this.chatElements || this.isStreaming) return;

    const streamId = ++this.streamCounter;
    this.currentStreamId = streamId;
    const isCurrent = (): boolean => this.currentStreamId === streamId;

    // BUG-821 — échanges affichés AVANT cette question (conversation rechargée comprise),
    // envoyés au modèle comme le fait le web ; calculés avant d'ajouter la question.
    const history = buildChatHistory(this.chatMessages);

    const userMessage: ChatMessage = { role: 'user', content: message };
    this.chatMessages.push(userMessage);
    appendChatBubble(this.chatElements.messagesContainer, userMessage);
    scrollToBottom(this.chatElements.messagesContainer);

    this.chatElements.textarea.value = '';
    this.chatElements.textarea.setCssProps({ '--rlk-chat-textarea-height': 'auto' });
    this.chatElements.sendButton.disabled = true;
    this.setStreamingState(true);
    this.setAnalysisPending(false);

    const { bubble, contentEl } = createStreamingBubble(this.chatElements.messagesContainer);
    scrollToBottom(this.chatElements.messagesContainer);

    this.activeRenderer = new StreamingMessageRenderer(contentEl, this.ctx.plugin.app);
    // US-001 EPIC-OBS-011 (FIX-2) — renderer propre à CE flux : `this.activeRenderer`
    // est partagé, une relance après text_done le remplace avant l'arrivée du `stop`.
    const streamRenderer = this.activeRenderer;

    const noteId = this.ctx.getCurrentNoteId();
    let streamSources: StreamChatSource[] = [];
    // US-001 EPIC-OBS-011 — ref partagée onTextDone/onDone : onTextDone nulle
    // `activeRenderer` et rend les chips avant l'arrivée du `stop`, donc onDone
    // doit RÉ-ÉCRIRE (upgrade) cette bulle + ce message quand des citations arrivent.
    let assistantMessage: ChatMessage | null = null;
    // US-001 EPIC-OBS-011 (OBJ-1) — promesse de finalisation du rendu brut lancée
    // par onTextDone. `finalize()` vide puis re-remplit le MÊME conteneur que le
    // rendu cité : onDone doit l'attendre avant l'upgrade, sinon le cité est
    // écrasé ou le texte brut est dupliqué sous lui.
    let finalizePromise: Promise<void> = Promise.resolve();
    let receivedFirstToken = false;

    const forceNew = this.forceNewConversation;
    this.forceNewConversation = false;

    const plugin = this.ctx.plugin;

    this.currentAbortController = this.chatStreamService.sendMessage(
      {
        message,
        noteId,
        conversationId: this.conversationId ?? undefined,
        forceNew: forceNew || undefined,
        graphMode: this.isGraphMode || undefined,
        lensMode: plugin.workbenchGraphMode === 'M1' ? 'concepts' : undefined,
        // IMP-130 — toujours explicite : sans outputLanguage, l'API retombe sur 'fr'.
        outputLanguage: resolveAiOutputLanguage(this.outputLanguage, getLocale()),
        history,
      },
      {
        onGraphUpdate: (ragSources) => {
          if (this.isGraphMode) {
            plugin.onWorkbenchEvent?.({ type: 'rag_highlight', ragNodeIds: ragSources });
          }
        },
        onGraphActions: (actions) => {
          if (this.isGraphMode && actions.length > 0) {
            plugin.onWorkbenchEvent?.({ type: 'graph_action', actions });
          }
        },
        onConceptLens: (data) => {
          this.mergeIntoConceptLensCache(data);
          if (this.isGraphMode && plugin.workbenchGraphMode === 'M1') {
            plugin.onWorkbenchEvent?.({ type: 'concept_lens', conceptLensPayload: data });
          }
        },
        onToken: (token) => {
          if (!receivedFirstToken) {
            receivedFirstToken = true;
            contentEl.empty();
          }
          this.activeRenderer?.appendDelta(token);
          if (this.chatElements) {
            scrollToBottom(this.chatElements.messagesContainer);
          }
        },
        onSources: (sources) => {
          streamSources = sources;
          this.emitNotesLensUpdate(sources);
        },
        onTextDone: () => {
          if (!isCurrent()) return;
          const text = this.activeRenderer?.getText() ?? '';
          finalizePromise = this.activeRenderer?.finalize() ?? Promise.resolve();
          this.activeRenderer = null;

          renderSourceChips(bubble, streamSources, {
            onSourceClick: (title) => {
              void plugin.app.workspace.openLinkText(title, '', false);
            },
          });

          assistantMessage = {
            role: 'assistant',
            content: text,
            sources: streamSources.length > 0 ? streamSources : undefined,
          };
          this.chatMessages.push(assistantMessage);

          if (this.chatElements) {
            this.chatElements.newConversationButton.show();
            scrollToBottom(this.chatElements.messagesContainer);
          }

          this.setStreamingState(false);
          this.setAnalysisPending(true);
          this.emitAnalysisPending(true);
        },
        onDone: (data) => {
          // TS-008 — `onDone` est typé `void` : rendu (finalisation + upgrade cité) = UI.
          void (async () => {
            if (isCurrent() && data.conversationId) {
              this.conversationId = data.conversationId;
            }
            if (isCurrent()) {
              this.setAnalysisPending(false);
            }
            this.emitAnalysisPending(false);

            if (this.activeRenderer && this.activeRenderer === streamRenderer) {
              // Chemin legacy : `stop` arrivé sans `text_done` préalable. Garde
              // d'identité (FIX-2) : ne jamais finaliser le renderer d'une relance.
              const text = this.activeRenderer.getText();
              await this.activeRenderer.finalize();
              this.activeRenderer = null;

              renderSourceChips(bubble, streamSources, {
                onSourceClick: (title) => {
                  void plugin.app.workspace.openLinkText(title, '', false);
                },
              });

              assistantMessage = {
                role: 'assistant',
                content: text,
                sources: streamSources.length > 0 ? streamSources : undefined,
              };
              this.chatMessages.push(assistantMessage);

              if (this.chatElements) {
                this.chatElements.newConversationButton.show();
                scrollToBottom(this.chatElements.messagesContainer);
              }
              if (isCurrent()) {
                this.setStreamingState(false);
              }
            }

            // US-001 EPIC-OBS-011 — upgrade cité (CA1/CA2).
            // `onTextDone` a déjà rendu les chips + poussé `assistantMessage` dans
            // le flux normal (il nulle `activeRenderer`, donc le bloc ci-dessus est
            // sauté). Quand le `stop` porte des citations rendables, on RÉ-ÉCRIT la
            // bulle en rendu cité (renderCitedMessage retire les chips, RG1) et on
            // enrichit le message stocké pour la restitution (CA5). CA3 : sinon on
            // conserve les chips.
            // OBJ-1 : attendre la fin du rendu brut AVANT d'écrire dans le même
            // conteneur, puis revérifier que la bulle appartient toujours à la
            // conversation affichée. Pas `isCurrent()` : onTextDone libère l'envoi
            // avant `stop`, une relance rendrait ce flux non courant alors que sa
            // bulle est toujours affichée (POST-REVIEW V10.2 — CA1). resetChat et
            // loadConversation vident le conteneur, donc détachent la bulle.
            await finalizePromise;
            const message = assistantMessage;
            const bubbleDisplayed = this.chatElements?.messagesContainer.contains(bubble) ?? false;
            if (bubbleDisplayed && message && hasRenderableCitations(data.citations)) {
              message.citations = data.citations;
              // D7 : texte brut complet (marqueurs `[SOURCE_N]` compris) — les segments,
              // rognés par l'API, ne servent qu'au comptage et à la numérotation.
              await renderCitedMessage(
                bubble,
                message.content,
                data.citations,
                plugin.app,
                this.getCitedComponent(),
                { onSourceClick: (source) => this.openCitedSource(source) }
              );
            }
          })();
        },
        onError: (error) => {
          if (isCurrent()) {
            this.setAnalysisPending(false);
          }
          this.emitAnalysisPending(false);
          const text = this.activeRenderer?.getText() ?? '';
          if (text.length > 0) {
            void this.activeRenderer?.finalize();
            this.chatMessages.push({ role: 'assistant', content: text });
          }
          this.activeRenderer = null;

          if (this.chatElements) {
            const errorEl = this.chatElements.messagesContainer.createDiv({
              cls: 'relinkia-chat-error',
            });
            errorEl.createEl('span', { text: error });

            const retryBtn = errorEl.createEl('button', {
              cls: 'relinkia-chat-retry-btn',
              text: t('common.retry'),
            });
            retryBtn.addEventListener('click', () => {
              errorEl.remove();
              const lastUserMsg = this.chatMessages.filter((m) => m.role === 'user').at(-1);
              if (lastUserMsg) {
                this.handleSendMessage(lastUserMsg.content);
              }
            });

            scrollToBottom(this.chatElements.messagesContainer);
          }
          if (isCurrent()) {
            this.setStreamingState(false);
          }
        },
      }
    );
  }

  private setStreamingState(streaming: boolean): void {
    this.isStreaming = streaming;
    if (this.chatElements) {
      this.chatElements.textarea.disabled = streaming;

      if (streaming) {
        setIcon(this.chatElements.sendButton, 'square');
        this.chatElements.sendButton.setAttribute('aria-label', t('conversation.stop'));
        this.chatElements.sendButton.disabled = false;
        this.chatElements.sendButton.classList.add('relinkia-chat-stop-btn');
      } else {
        setIcon(this.chatElements.sendButton, 'send');
        this.chatElements.sendButton.setAttribute('aria-label', t('conversation.send'));
        this.chatElements.sendButton.disabled = true;
        this.chatElements.sendButton.classList.remove('relinkia-chat-stop-btn');
        this.chatElements.textarea.focus();
      }
    }
  }

  private handleStopStream(): void {
    if (!this.isStreaming) return;

    this.currentAbortController?.abort();
    this.currentAbortController = null;

    const text = this.activeRenderer?.getText() ?? '';
    if (text.length > 0) {
      void this.activeRenderer?.finalize();
      this.chatMessages.push({ role: 'assistant', content: text });
    }
    this.activeRenderer = null;

    if (this.chatElements && this.chatMessages.length > 0) {
      this.chatElements.newConversationButton.show();
      scrollToBottom(this.chatElements.messagesContainer);
    }

    this.setStreamingState(false);
  }

  /**
   * Ouvre la note source d'une citation (badge ou item du panneau).
   *
   * US-001 EPIC-OBS-011 :
   * - RG2 : chaîne de résolution — chemin exact (`vaultPath`), puis titre si le
   *   chemin est absent OU ne se résout plus (note déplacée/renommée depuis la
   *   conversation — OBJ-5).
   * - CA4 : si la source porte un `sectionTitle`, ancre `#section` posée sur la
   *   note RÉSOLUE ; caractères réservés des liens Obsidian retirés (OBJ-11).
   * - CA6 : rien de résolu → `Notice` non bloquante, pas d'erreur.
   */
  private openCitedSource(source: ChatCitedSource): void {
    const app = this.ctx.plugin.app;
    const byPath = source.vaultPath ? app.vault?.getAbstractFileByPath?.(source.vaultPath) : null;
    const resolvedPath =
      byPath?.path ?? app.metadataCache?.getFirstLinkpathDest?.(source.title, '')?.path ?? null;

    if (!resolvedPath) {
      new Notice(CITED_LABELS.sourceNotFound());
      return;
    }

    const section = source.sectionTitle?.replace(/[#|^[\]]/g, ' ').trim();
    const target = section ? `${resolvedPath}#${section}` : resolvedPath;
    void app.workspace.openLinkText(target, '', false);
  }

  /** D6 — Component des rendus cités de la conversation courante (créé à la demande). */
  private getCitedComponent(): Component {
    if (!this.citedComponent) {
      this.citedComponent = new Component();
      this.citedComponent.load();
    }
    return this.citedComponent;
  }

  /** D6 — décharge les rendus cités de la conversation quittée. */
  private releaseCitedComponent(): void {
    this.citedComponent?.unload();
    this.citedComponent = null;
  }

  // =========================================================
  // === Concept-lens cache ===
  // =========================================================

  private mergeIntoConceptLensCache(data: ConceptLensUpdatedPayload): void {
    if (!this.conceptLensCache) {
      this.conceptLensCache = { conceptNodes: [], inferredEdges: [], sessionId: null };
    }
    const existingNodeIds = new Set(this.conceptLensCache.conceptNodes.map((n) => n.id));
    for (const node of data.conceptNodes) {
      if (!existingNodeIds.has(node.id)) {
        existingNodeIds.add(node.id);
        this.conceptLensCache.conceptNodes.push(node);
      }
    }
    const existingEdgeKeys = new Set(
      this.conceptLensCache.inferredEdges.map((e) => `${e.source}|${e.type}|${e.target}`)
    );
    for (const edge of data.inferredEdges) {
      const key = `${edge.source}|${edge.type}|${edge.target}`;
      if (!existingEdgeKeys.has(key)) {
        existingEdgeKeys.add(key);
        this.conceptLensCache.inferredEdges.push(edge);
      }
    }
  }

  private emitNotesLensUpdate(sources: StreamChatSource[], reset = false): void {
    if (this.ctx.plugin.workbenchGraphMode !== 'M1') return;
    if (sources.length === 0 && !reset) return;
    const noteIds = sources.map((s) => s.noteId).filter((id) => !!id);
    this.ctx.plugin.onWorkbenchEvent?.({
      type: 'workbench:notes-lens-update',
      noteIds,
      resetNoteIds: reset,
    });
  }

  private replayNotesLensToGraph(): void {
    const allSources: StreamChatSource[] = [];
    for (const msg of this.chatMessages) {
      if (msg.role === 'assistant' && msg.sources) {
        allSources.push(...msg.sources);
      }
    }
    this.emitNotesLensUpdate(allSources, true);
  }

  private emitAnalysisPending(pending: boolean): void {
    if (this.ctx.plugin.workbenchGraphMode !== 'M1') return;
    this.ctx.plugin.onWorkbenchEvent?.({
      type: 'workbench:analysis-pending',
      analysisPending: pending,
    });
  }

  // =========================================================
  // === Mode graphe ===
  // =========================================================

  private renderGraphModeBanner(): void {
    this.graphModeBannerEl?.remove();
    this.graphModeBannerEl = null;

    if (!this.isGraphMode) return;
    const container = this.container;
    if (!container) return;

    const mode = this.ctx.plugin.workbenchGraphMode;
    const modeLabel =
      mode === 'M1' || mode === 'M2' || mode === 'M3'
        ? t(`workbench.mode.${mode}`)
        : t('conversation.graphMode.default');

    const banner = document.createElement('div');
    banner.className = 'relinkia-graph-mode-banner';
    banner.title = t('conversation.graphMode.hint');

    const icon = document.createElement('span');
    icon.className = 'relinkia-graph-mode-icon';
    icon.setAttribute('aria-hidden', 'true');
    // TS-001 EPIC-OBS-006 (G24, REV-E `no-unsanitized`) : même pictogramme, construit en DOM.
    icon.createSvg(
      'svg',
      {
        attr: {
          width: '12',
          height: '12',
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.2',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      },
      (svg) => {
        svg.createSvg('circle', { attr: { cx: '12', cy: '5', r: '2' } });
        svg.createSvg('circle', { attr: { cx: '5', cy: '19', r: '2' } });
        svg.createSvg('circle', { attr: { cx: '19', cy: '19', r: '2' } });
        svg.createSvg('line', { attr: { x1: '12', y1: '7', x2: '5', y2: '17' } });
        svg.createSvg('line', { attr: { x1: '12', y1: '7', x2: '19', y2: '17' } });
      }
    );

    const label = document.createElement('span');
    label.className = 'relinkia-graph-mode-label';
    label.textContent = t('conversation.graphMode.label', { mode: modeLabel });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'relinkia-graph-mode-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', t('conversation.graphMode.exit'));
    closeBtn.title = t('conversation.graphMode.exit');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.setGraphMode(false));

    banner.appendChild(icon);
    banner.appendChild(label);
    banner.appendChild(closeBtn);

    container.insertBefore(banner, container.firstChild);
    this.graphModeBannerEl = banner;
  }

  // =========================================================
  // === Indicateur analyse ===
  // =========================================================

  private setAnalysisPending(pending: boolean): void {
    if (pending === this.isAnalysisPending) return;
    this.isAnalysisPending = pending;
    this.renderAnalysisIndicator();
  }

  private renderAnalysisIndicator(): void {
    this.analysisIndicatorEl?.remove();
    this.analysisIndicatorEl = null;

    if (!this.isAnalysisPending) return;
    if (!this.chatElements) return;

    const indicator = document.createElement('div');
    indicator.className = 'relinkia-analysis-indicator';
    indicator.title = t('conversation.analysis.hint');

    const spinner = document.createElement('span');
    spinner.className = 'relinkia-analysis-indicator-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    indicator.appendChild(spinner);

    const label = document.createElement('span');
    label.className = 'relinkia-analysis-indicator-label';
    label.textContent = t('conversation.analysis.label');
    indicator.appendChild(label);

    const textarea = this.chatElements.textarea;
    const inputWrapper = textarea.parentElement;
    if (inputWrapper) {
      inputWrapper.parentElement?.insertBefore(indicator, inputWrapper);
    } else {
      this.chatElements.messagesContainer.appendChild(indicator);
    }
    this.analysisIndicatorEl = indicator;
  }

  // =========================================================
  // === Switch langue (US-002 EPIC-OBS-010) ===
  // =========================================================

  private renderLanguageSwitch(): void {
    this.languageSwitchEl?.remove();
    this.languageSwitchEl = null;

    if (!this.chatElements) return;

    const switchEl = document.createElement('div');
    switchEl.className = 'relinkia-language-switch';

    for (const lang of ['fr', 'en', 'auto'] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'relinkia-language-btn';
      btn.dataset.lang = lang;
      if (lang === this.outputLanguage) btn.classList.add('is-active');
      btn.textContent = lang;
      btn.addEventListener('click', () => void this.onLanguageChange(lang));
      switchEl.appendChild(btn);
    }

    // Insert before messages container
    const parent = this.chatElements.messagesContainer.parentElement ?? this.container;
    if (parent) {
      parent.insertBefore(switchEl, this.chatElements.messagesContainer);
    }
    this.languageSwitchEl = switchEl;
    this.updateLanguageSwitchUI();
  }

  /**
   * Bouton actif + libellé du bouton auto. En mode auto, la langue effective affichée est
   * celle de l'interface (IMP-130), la même que celle envoyée à l'API : `auto (en)`.
   */
  private updateLanguageSwitchUI(): void {
    if (!this.languageSwitchEl) return;
    const langs: AiLanguageChoice[] = ['fr', 'en', 'auto'];
    const buttons = this.languageSwitchEl.querySelectorAll<HTMLElement>('.relinkia-language-btn');
    buttons.forEach((btn, i) => {
      const lang = langs[i];
      btn.classList.toggle('is-active', lang === this.outputLanguage);
      if (lang === 'auto' && this.outputLanguage === 'auto') {
        btn.textContent = t('conversation.language.autoWith', {
          lang: resolveAiOutputLanguage('auto', getLocale()),
        });
      } else {
        btn.textContent = lang;
      }
    });
  }

  private async onLanguageChange(lang: AiLanguageChoice): Promise<void> {
    if (lang === this.outputLanguage) return;
    this.outputLanguage = lang;
    this.languageChosenInSession = true;
    this.updateLanguageSwitchUI();
    void this.persistLanguagePreference(lang);
  }

  /**
   * IMP-131 — enregistre le choix sur le compte (préférence commune au plugin et au web).
   * Échec (serveur indisponible) : le choix reste appliqué pour la session, sans message.
   */
  private async persistLanguagePreference(lang: AiLanguageChoice): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;
    try {
      await apiClient.patch('users/me/preferences', { aiOutputLanguage: lang });
    } catch {
      // IMP-131 (CA6) — non bloquant : le choix vaut pour la session
    }
  }

  /** IMP-131 — relit le choix enregistré sur le compte (`GET /api/users/me`). */
  private async loadLanguagePreference(): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;
    try {
      const me = await apiClient.get<UserMeResponse>('users/me');
      const pref = me?.profile?.preferences?.aiOutputLanguage;
      if (this.languageChosenInSession) return;
      if (pref === 'fr' || pref === 'en' || pref === 'auto') {
        this.outputLanguage = pref;
        this.updateLanguageSwitchUI();
      }
    } catch {
      // silently ignore — default stays 'auto'
    }
  }

  // =========================================================
  // === Reset & historique ===
  // =========================================================

  private resetChat(): void {
    this.currentAbortController?.abort();
    this.currentAbortController = null;
    this.activeRenderer?.destroy();
    this.activeRenderer = null;
    this.releaseCitedComponent();

    this.currentStreamId = ++this.streamCounter;

    this.conversationId = null;
    this.chatMessages = [];
    this.isStreaming = false;
    this.conceptLensCache = null;

    this.setAnalysisPending(false);

    this.ctx.plugin.onWorkbenchEvent?.({ type: 'workbench:conversation-reset' });

    if (this.chatElements) {
      this.chatElements.messagesContainer.empty();
      if (this.chatCallbacks) {
        renderChatPlaceholder(this.chatElements.messagesContainer, this.chatCallbacks);
      }
      this.chatElements.newConversationButton.hide();
      this.chatElements.textarea.disabled = false;
      this.chatElements.textarea.value = '';
      this.chatElements.sendButton.disabled = true;
      this.chatElements.textarea.focus();
    }
  }

  private async loadConversation(conversationId: string): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    const container = this.container;
    if (!apiClient || !container) return;

    try {
      const detail = await apiClient.get<{
        _id: string;
        noteId?: string;
        title?: string;
        messages: Array<{
          role: 'user' | 'assistant';
          content: string;
          timestamp: string;
          sources?: Array<{ noteId: string; title: string }>;
          /** US-001 EPIC-OBS-011 — réponse citée persistée, restituée telle quelle (CA5). */
          citations?: ChatCitedResponse;
          conceptLens?: {
            concepts: Array<{ name: string; isNew: boolean; sourceNoteIds: string[] }>;
            inferredRelations: Array<{
              sourceConceptName: string;
              targetConceptName: string;
              relationType: string;
              confidence?: number;
              justification: string;
            }>;
          };
        }>;
      }>(`ai/conversations/${conversationId}`);

      this.currentAbortController?.abort();
      this.currentAbortController = null;
      this.currentStreamId = ++this.streamCounter;

      this.conversationId = conversationId;
      this.releaseCitedComponent();
      this.chatMessages = detail.messages.map((m) => ({
        role: m.role,
        content: m.content,
        sources: m.sources,
        // US-001 EPIC-OBS-011 — restitution des citations (CA5).
        citations: m.citations,
      }));

      this.chatElements = renderChatView(container, {
        onSend: (message) => this.handleSendMessage(message),
        onNewConversation: () => {
          this.forceNewConversation = true;
          this.resetChat();
        },
        onStop: () => this.handleStopStream(),
        onShowHistory: () => this.openConversationsDropdown(),
        onArchive: () => void this.archiveCurrentConversation(),
        onSettings: () => this.openPluginSettings(),
        onExport: () => void this.exportConversationToMarkdown(),
      });
      this.renderLanguageSwitch();
      this.renderGraphModeBanner();
      this.renderAnalysisIndicator();

      for (const detailMsg of detail.messages) {
        const chatMsg: ChatMessage = { role: detailMsg.role, content: detailMsg.content };
        // US-001 EPIC-OBS-011 — restitution au rechargement (CA5) : rendu cité si
        // des citations rendables sont persistées (RG1 exclusion), chips sinon.
        // OBJ-1 (même classe de course) : pour une bulle citée, pas de rendu
        // Markdown brut asynchrone dans appendChatBubble (on omet `app`), sinon il
        // s'ajouterait après le rendu cité.
        const cited = detailMsg.role === 'assistant' && hasRenderableCitations(detailMsg.citations);
        const bubble = appendChatBubble(
          this.chatElements.messagesContainer,
          chatMsg,
          cited ? undefined : this.ctx.plugin.app
        );
        if (cited && detailMsg.citations) {
          void renderCitedMessage(
            bubble,
            detailMsg.content,
            detailMsg.citations,
            this.ctx.plugin.app,
            this.getCitedComponent(),
            { onSourceClick: (source) => this.openCitedSource(source) }
          );
        } else if (detailMsg.role === 'assistant' && detailMsg.sources?.length) {
          renderSourceChips(bubble, detailMsg.sources, {
            onSourceClick: (title) => {
              void this.ctx.plugin.app.workspace.openLinkText(title, '', false);
            },
          });
        }
      }

      if (this.chatMessages.length > 0) {
        this.chatElements.newConversationButton.show();
      }
      scrollToBottom(this.chatElements.messagesContainer);

      // Reconstruction concept-lens depuis l'historique
      const conceptNames = new Set<string>();
      const relationKeys = new Set<string>();
      const allConcepts: Array<{ name: string; isNew: boolean; sourceNoteIds: string[] }> = [];
      const allRelations: Array<{
        sourceConceptName: string;
        targetConceptName: string;
        relationType: string;
        confidence?: number;
        justification: string;
      }> = [];

      for (const msg of detail.messages) {
        if (msg.role !== 'assistant' || !msg.conceptLens) continue;
        for (const c of msg.conceptLens.concepts ?? []) {
          if (!conceptNames.has(c.name)) {
            conceptNames.add(c.name);
            allConcepts.push(c);
          }
        }
        for (const r of msg.conceptLens.inferredRelations ?? []) {
          const key = `${r.sourceConceptName}|${r.relationType}|${r.targetConceptName}`;
          if (!relationKeys.has(key)) {
            relationKeys.add(key);
            allRelations.push(r);
          }
        }
      }

      if (allConcepts.length > 0) {
        this.conceptLensCache = {
          conceptNodes: allConcepts.map((c) => ({
            id: c.name,
            label: c.name,
            sourceNoteIds: c.sourceNoteIds,
            isNew: c.isNew,
          })),
          inferredEdges: allRelations.map((r) => ({
            source: r.sourceConceptName,
            target: r.targetConceptName,
            type: r.relationType,
            justification: r.justification,
            isInferred: true,
          })),
          sessionId: null,
        };
        if (this.ctx.plugin.workbenchGraphMode === 'M1') {
          this.ctx.plugin.onWorkbenchEvent?.({
            type: 'concept_lens',
            resetConceptLens: true,
            conceptLensPayload: this.conceptLensCache,
          });
        }
      }

      this.replayNotesLensToGraph();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('conversation.error.load', { message }));
    }
  }

  private async deleteConversation(conversationId: string): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    try {
      await apiClient.delete(`ai/conversations/${conversationId}`);
      if (this.conversationId === conversationId) {
        this.conversationId = null;
        this.chatMessages = [];
      }
      void this.loadConversationsForDropdown();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('conversation.error.delete', { message }));
    }
  }

  private backToChat(): void {
    const container = this.container;
    if (!container) return;

    this.chatElements = renderChatView(container, {
      onSend: (message) => this.handleSendMessage(message),
      onNewConversation: () => {
        this.forceNewConversation = true;
        this.resetChat();
      },
      onStop: () => this.handleStopStream(),
      onShowHistory: () => this.openConversationsDropdown(),
      onArchive: () => void this.archiveCurrentConversation(),
      onSettings: () => this.openPluginSettings(),
      onExport: () => void this.exportConversationToMarkdown(),
    });
    this.renderLanguageSwitch();
    this.renderGraphModeBanner();
    this.renderAnalysisIndicator();

    this.releaseCitedComponent();
    for (const msg of this.chatMessages) {
      // US-001 EPIC-OBS-011 — même règle qu'au rechargement (CA5/RG1/OBJ-1) :
      // cité si citations rendables, chips sinon.
      const cited = msg.role === 'assistant' && hasRenderableCitations(msg.citations);
      const bubble = appendChatBubble(
        this.chatElements.messagesContainer,
        msg,
        cited ? undefined : this.ctx.plugin.app
      );
      if (cited && msg.citations) {
        void renderCitedMessage(
          bubble,
          msg.content,
          msg.citations,
          this.ctx.plugin.app,
          this.getCitedComponent(),
          {
            onSourceClick: (source) => this.openCitedSource(source),
          }
        );
      } else if (msg.role === 'assistant' && msg.sources?.length) {
        renderSourceChips(bubble, msg.sources, {
          onSourceClick: (title) => {
            void this.ctx.plugin.app.workspace.openLinkText(title, '', false);
          },
        });
      }
    }

    if (this.chatMessages.length > 0) {
      this.chatElements.newConversationButton.show();
    }
    scrollToBottom(this.chatElements.messagesContainer);
  }

  // =========================================================
  // === Dropdown historique (CA1) ===
  // =========================================================

  /**
   * Ouvre le dropdown des conversations.
   * Crée un overlay positionné en absolu et configure la détection click-outside.
   */
  private openConversationsDropdown(): void {
    if (this.dropdownOverlay) {
      this.closeConversationsDropdown();
      return;
    }
    const container = this.container;
    if (!container) return;

    // Créer l'overlay
    this.dropdownOverlay = container.createDiv({
      cls: 'relinkia-conversations-dropdown',
    });

    // Charger les conversations
    void this.loadConversationsForDropdown();

    // Setup click-outside handler
    this.dropdownClickOutsideHandler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        this.dropdownOverlay &&
        !this.dropdownOverlay.contains(target) &&
        !document.querySelector('.relinkia-chat-history-btn')?.contains(target)
      ) {
        this.closeConversationsDropdown();
      }
    };
    document.addEventListener('mousedown', this.dropdownClickOutsideHandler);
  }

  /**
   * Ferme le dropdown des conversations et nettoie les handlers.
   */
  private closeConversationsDropdown(): void {
    if (this.dropdownClickOutsideHandler) {
      document.removeEventListener('mousedown', this.dropdownClickOutsideHandler);
      this.dropdownClickOutsideHandler = null;
    }
    if (this.dropdownOverlay) {
      this.dropdownOverlay.remove();
      this.dropdownOverlay = null;
    }
  }

  /**
   * Charge les conversations dans le dropdown.
   * Appelé au lancement du dropdown et quand le mode graphe change.
   */
  private async loadConversationsForDropdown(): Promise<void> {
    const apiClient = this.ctx.getApiClient();
    if (!apiClient || !this.dropdownOverlay) return;

    try {
      let query = '';
      if (this.isGraphMode) {
        query = '?isGraph=true';
      } else if (this.ctx.getCurrentNoteId()) {
        query = `?noteId=${this.ctx.getCurrentNoteId()}`;
      }
      const conversations = await apiClient.get<ConversationListItem[]>(`ai/conversations${query}`);

      // Ajouter la conversation courante si elle existe et n'est pas dans la liste
      if (this.conversationId && this.chatMessages.length > 0) {
        const found = conversations.some((c) => c._id === this.conversationId);
        if (!found) {
          const firstUserMsg = this.chatMessages.find((m) => m.role === 'user');
          conversations.unshift({
            _id: this.conversationId,
            noteId: this.ctx.getCurrentNoteId(),
            title: firstUserMsg?.content.slice(0, 100),
            lastMessageAt: new Date().toISOString(),
            messageCount: this.chatMessages.length,
            preview: firstUserMsg?.content.slice(0, 100) ?? '',
          });
        }
      }

      // Rendre la liste dans le dropdown
      this.dropdownOverlay.empty();
      renderConversationList(
        this.dropdownOverlay,
        conversations,
        {
          onSelect: (id) => {
            this.closeConversationsDropdown();
            void this.loadConversation(id);
          },
          onDelete: (id) => {
            void this.deleteConversation(id);
            // Lister reste ouvert, se recharge après suppression
          },
          onBack: () => this.closeConversationsDropdown(),
        },
        this.conversationId
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('conversation.error.loadList', { message }));
      this.closeConversationsDropdown();
    }
  }

  /**
   * Archive la conversation courante avec confirmation.
   */
  private async archiveCurrentConversation(): Promise<void> {
    if (!this.conversationId) {
      new Notice(t('conversation.archive.none'));
      return;
    }

    const apiClient = this.ctx.getApiClient();
    if (!apiClient) return;

    const confirmDelete = await new Promise<boolean>((resolve) => {
      const modal = new Modal(this.ctx.plugin.app);
      modal.contentEl.createEl('h2', { text: t('conversation.archive.confirmTitle') });
      modal.contentEl.createEl('p', {
        text: t('conversation.archive.confirmText'),
      });

      const buttonContainer = modal.contentEl.createDiv();
      const confirmBtn = buttonContainer.createEl('button', {
        cls: 'mod-cta',
        text: t('conversation.archive.confirm'),
      });
      const cancelBtn = buttonContainer.createEl('button', {
        text: t('common.cancel'),
      });

      confirmBtn.addEventListener('click', () => {
        resolve(true);
        modal.close();
      });
      cancelBtn.addEventListener('click', () => {
        resolve(false);
        modal.close();
      });

      modal.open();
    });

    if (!confirmDelete) return;

    try {
      await apiClient.delete(`ai/conversations/${this.conversationId}`);
      this.conversationId = null;
      this.chatMessages = [];
      this.resetChat();
      new Notice(t('conversation.archive.done'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('conversation.archive.error', { message }));
    }
  }

  /**
   * Exporte la conversation en Markdown.
   * Crée un fichier dans la vault et affiche une notice interactive.
   * EPIC-OBS-010 — US-003
   */
  private async exportConversationToMarkdown(): Promise<void> {
    // Step 1: Validation
    if (this.chatMessages.length === 0) {
      new Notice(t('conversation.export.empty'));
      return;
    }

    // Step 2: Generate safe filename
    const plugin = this.ctx.plugin;
    const noteTitle = this.ctx.getCurrentNoteTitle();
    const dateStr = new Date().toISOString().split('T')[0];
    const safeTitle = noteTitle.replace(/[/\\:*?"<>|]/g, '_').slice(0, 50);
    const filename = `conversation-${dateStr}-${safeTitle}.md`;

    try {
      // Step 3: Generate markdown content
      const markdownContent = this.buildConversationMarkdown(noteTitle, dateStr);

      // Step 4: Create file in vault
      const file = await plugin.app.vault.create(filename, markdownContent);

      // Step 5: Show interactive notice with link
      const notice = new Notice('');
      const noticeEl = notice.noticeEl;
      noticeEl.empty();

      const textEl = noticeEl.createEl('span');
      textEl.textContent = t('conversation.export.done');

      const linkBtn = noticeEl.createEl('button', {
        text: filename,
        cls: 'relinkia-export-link-btn',
      });
      linkBtn.addEventListener('click', () => {
        void plugin.app.workspace.openLinkText(file.path, '', false);
        notice.hide();
      });

      // Auto-dismiss after 5 seconds
      setTimeout(() => notice.hide(), 5000);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : t('common.unknownError');
      new Notice(t('conversation.export.error', { message }));
    }
  }

  /**
   * Génère le contenu Markdown d'une conversation.
   * Formatte avec titre, date, messages utilisateur/IA, sources.
   */
  private buildConversationMarkdown(noteTitle: string, dateStr: string): string {
    const lines: string[] = [];

    // Header
    lines.push(`# ${noteTitle}`);
    lines.push('');
    lines.push(t('conversation.export.date', { date: dateStr }));
    lines.push('');

    // Collect all sources
    const allSources = new Set<string>();

    // Messages
    for (const msg of this.chatMessages) {
      if (msg.role === 'user') {
        lines.push(t('conversation.export.user'));
        lines.push(msg.content);
        lines.push('');
      } else if (msg.role === 'assistant') {
        lines.push(t('conversation.export.assistant'));
        lines.push(msg.content);

        // Add sources for this message if available
        if (msg.sources && msg.sources.length > 0) {
          lines.push('');
          lines.push(t('conversation.sources'));
          for (const source of msg.sources) {
            lines.push(`- [[${source.title}]]`);
            allSources.add(source.title);
          }
        }
        lines.push('');
      }
    }

    // Global sources section
    if (allSources.size > 0) {
      lines.push('---');
      lines.push('');
      lines.push(t('conversation.export.allSources'));
      lines.push('');
      for (const source of Array.from(allSources).sort()) {
        lines.push(`- [[${source}]]`);
      }
    }

    return lines.join('\n');
  }

  /**
   * Ouvre les paramètres du plugin.
   */
  private openPluginSettings(): void {
    // Ouvrir les settings via l'API Obsidian (interne, typée dans obsidian-internals.d.ts)
    const app = this.ctx.plugin.app;
    app.setting?.open?.();
    app.setting?.openTabById?.('relinkia');
  }
}
