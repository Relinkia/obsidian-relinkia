import { Component, MarkdownRenderer, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import type { ChatMessage, StreamChatSource } from '../types/chat-stream';
import { t } from '../i18n';

export interface ChatViewElements {
  messagesContainer: HTMLElement;
  textarea: HTMLTextAreaElement;
  sendButton: HTMLButtonElement;
  newConversationButton: HTMLButtonElement;
}

export interface ChatViewCallbacks {
  onSend: (message: string) => void;
  onNewConversation: () => void;
  onStop?: () => void;
  onShowHistory?: () => void;
  onArchive?: () => void;
  onSettings?: () => void;
  onExport?: () => void;
}

const MAX_TEXTAREA_ROWS = 5;
const MAX_MESSAGE_LENGTH = 10_000;

/**
 * Construit la structure DOM du chat dans le conteneur.
 * Retourne les references aux elements pour interaction.
 */
export function renderChatView(
  container: HTMLElement,
  callbacks: ChatViewCallbacks
): ChatViewElements {
  container.empty();
  container.addClass('relinkia-chat-container');

  // Header avec boutons nouvelle conversation + historique
  const header = container.createDiv({ cls: 'relinkia-chat-header' });

  // Bouton historique (toujours visible)
  if (callbacks.onShowHistory) {
    const historyButton = header.createEl('button', {
      cls: 'relinkia-chat-history-btn',
      attr: { 'aria-label': t('conversation.historyLabel') },
    });
    setIcon(historyButton, 'history');
    historyButton.createEl('span', { text: t('conversation.history') });
    historyButton.addEventListener('click', () => callbacks.onShowHistory?.());
  }

  // Bouton nouvelle conversation (caché par défaut)
  const newConversationButton = header.createEl('button', {
    cls: 'relinkia-chat-new-conversation-btn',
    attr: { 'aria-label': t('conversation.new') },
  });
  newConversationButton.hide();
  setIcon(newConversationButton, 'plus');
  newConversationButton.createEl('span', { text: t('conversation.new') });
  newConversationButton.addEventListener('click', () => {
    callbacks.onNewConversation();
  });

  // Bouton Archive
  if (callbacks.onArchive) {
    const archiveButton = header.createEl('button', {
      cls: 'relinkia-chat-archive-btn',
      attr: { 'aria-label': t('conversation.archiveLabel') },
    });
    setIcon(archiveButton, 'archive');
    archiveButton.addEventListener('click', () => callbacks.onArchive?.());
  }

  // Bouton Export (NEW)
  if (callbacks.onExport) {
    const exportButton = header.createEl('button', {
      cls: 'relinkia-chat-export-btn',
      attr: { 'aria-label': t('conversation.exportLabel') },
    });
    setIcon(exportButton, 'download');
    exportButton.addEventListener('click', () => callbacks.onExport?.());
  }

  // Bouton Paramètres
  if (callbacks.onSettings) {
    const settingsButton = header.createEl('button', {
      cls: 'relinkia-chat-settings-btn',
      attr: { 'aria-label': t('conversation.settings') },
    });
    setIcon(settingsButton, 'settings');
    settingsButton.addEventListener('click', () => callbacks.onSettings?.());
  }

  // Zone de messages
  const messagesContainer = container.createDiv({
    cls: 'relinkia-chat-messages',
  });

  // Placeholder affiché quand aucune conversation n'est en cours
  renderChatPlaceholder(messagesContainer, callbacks);

  // Zone de saisie
  const inputArea = container.createDiv({
    cls: 'relinkia-chat-input-area',
  });

  const textarea = inputArea.createEl('textarea', {
    cls: 'relinkia-chat-textarea',
    attr: {
      placeholder: t('conversation.input.placeholder'),
      rows: '1',
      maxlength: String(MAX_MESSAGE_LENGTH),
    },
  });

  const sendButton = inputArea.createEl('button', {
    cls: 'relinkia-chat-send-btn',
    attr: { disabled: 'true', 'aria-label': t('conversation.send') },
  });
  setIcon(sendButton, 'send');

  // Auto-resize textarea
  textarea.addEventListener('input', () => {
    textarea.setCssProps({ '--rlk-chat-textarea-height': 'auto' });
    const lineHeight = parseInt(getComputedStyle(textarea).lineHeight) || 20;
    const maxHeight = lineHeight * MAX_TEXTAREA_ROWS;
    textarea.setCssProps({
      '--rlk-chat-textarea-height': `${Math.min(textarea.scrollHeight, maxHeight)}px`,
    });

    // Toggle send button
    const hasContent = textarea.value.trim().length > 0;
    sendButton.disabled = !hasContent;
  });

  // Send on Enter (not Shift+Enter)
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const message = textarea.value.trim();
      if (message.length > 0) {
        callbacks.onSend(message);
      }
    }
  });

  // Send on button click (also handles stop during streaming)
  sendButton.addEventListener('click', () => {
    if (sendButton.classList.contains('relinkia-chat-stop-btn')) {
      callbacks.onStop?.();
      return;
    }
    const message = textarea.value.trim();
    if (message.length > 0) {
      callbacks.onSend(message);
    }
  });

  return { messagesContainer, textarea, sendButton, newConversationButton };
}

const CHAT_PLACEHOLDER_CLS = 'relinkia-chat-placeholder';

/** Suggestions d'accueil : CLÉS traduites au rendu (OBJ-8) ; le texte affiché est aussi le message envoyé. */
const SUGGESTED_PROMPT_KEYS = [
  'conversation.prompt.topic',
  'conversation.prompt.connections',
  'conversation.prompt.summary',
] as const;

/**
 * Affiche un placeholder centré dans la zone de messages quand aucune conversation
 * n'est en cours : icône, titre, sous-titre, et suggestions de prompts cliquables.
 */
export function renderChatPlaceholder(
  messagesContainer: HTMLElement,
  callbacks: ChatViewCallbacks
): void {
  const wrapper = messagesContainer.createDiv({ cls: CHAT_PLACEHOLDER_CLS });

  // Icône sparkles (via SVG inline pour avoir le style de la maquette)
  const iconEl = wrapper.createDiv({ cls: 'relinkia-chat-placeholder-icon' });
  setIcon(iconEl, 'sparkles');

  wrapper.createEl('div', {
    cls: 'relinkia-chat-placeholder-title',
    text: t('conversation.welcome.title'),
  });
  wrapper.createEl('div', {
    cls: 'relinkia-chat-placeholder-subtitle',
    text: t('conversation.welcome.subtitle'),
  });

  const promptsContainer = wrapper.createDiv({ cls: 'relinkia-chat-placeholder-prompts' });
  for (const promptKey of SUGGESTED_PROMPT_KEYS) {
    const prompt = t(promptKey);
    const btn = promptsContainer.createEl('button', {
      cls: 'relinkia-chat-placeholder-prompt',
      text: prompt,
    });
    btn.addEventListener('click', () => {
      callbacks.onSend(prompt);
    });
  }
}

/**
 * Supprime le placeholder du conteneur de messages (si présent).
 * Appelé avant d'ajouter la première bulle.
 */
export function clearChatPlaceholder(messagesContainer: HTMLElement): void {
  const placeholder = messagesContainer.querySelector(`.${CHAT_PLACEHOLDER_CLS}`);
  placeholder?.remove();
}

/**
 * Ajoute une bulle de message au conteneur.
 * Si `app` est fourni, les messages assistant sont rendus en Markdown.
 */
export function appendChatBubble(
  container: HTMLElement,
  message: ChatMessage,
  app?: App
): HTMLElement {
  clearChatPlaceholder(container);
  const bubble = container.createDiv({
    cls: `relinkia-chat-bubble relinkia-chat-bubble--${message.role}`,
  });

  if (message.role === 'assistant') {
    const label = bubble.createDiv({ cls: 'relinkia-chat-bubble-label' });
    label.textContent = 'Relinkia';
  }

  const content = bubble.createDiv({ cls: 'relinkia-chat-bubble-content' });

  if (message.role === 'assistant' && app) {
    content.addClass('relinkia-chat-rendered');
    const component = new Component();
    component.load();
    void MarkdownRenderer.render(app, message.content, content, '', component);
  } else {
    content.textContent = message.content;
  }

  return bubble;
}

export interface StreamingBubbleElements {
  bubble: HTMLElement;
  contentEl: HTMLElement;
}

/**
 * Cree une bulle assistant en mode streaming avec indicateur de chargement.
 * Retourne la bulle et le conteneur de contenu pour le StreamingMessageRenderer.
 */
export function createStreamingBubble(container: HTMLElement): StreamingBubbleElements {
  clearChatPlaceholder(container);
  const bubble = container.createDiv({
    cls: 'relinkia-chat-bubble relinkia-chat-bubble--assistant',
  });

  const label = bubble.createDiv({ cls: 'relinkia-chat-bubble-label' });
  label.textContent = 'Relinkia';

  const contentEl = bubble.createDiv({
    cls: 'relinkia-chat-bubble-content',
  });

  // Indicateur de chargement initial
  const spinner = contentEl.createDiv({
    cls: 'relinkia-chat-thinking',
  });
  spinner.createEl('span', { cls: 'relinkia-extracting-spinner' });
  spinner.createEl('span', { text: t('conversation.thinking') });

  return { bubble, contentEl };
}

/**
 * Rend un message d'etat non connecte.
 */
export function renderChatNotConnected(container: HTMLElement): void {
  container.empty();
  const wrapper = container.createDiv({
    cls: 'relinkia-state-message relinkia-state--warning',
  });
  wrapper.createEl('p', {
    cls: 'relinkia-state-text',
    text: t('conversation.notConnected'),
  });
}

const MAX_VISIBLE_SOURCES = 10;

export interface SourceChipCallbacks {
  onSourceClick: (title: string) => void;
}

/**
 * Affiche les sources citees sous forme de chips cliquables.
 * Ajoute la section dans le conteneur parent (typiquement la bulle assistant).
 * Ne rend rien si la liste est vide.
 */
export function renderSourceChips(
  container: HTMLElement,
  sources: StreamChatSource[],
  callbacks: SourceChipCallbacks
): void {
  if (sources.length === 0) return;

  const section = container.createDiv({ cls: 'relinkia-chat-sources' });
  section.createEl('span', {
    cls: 'relinkia-chat-sources-label',
    text: t('conversation.sources'),
  });

  const chipsContainer = section.createDiv({
    cls: 'relinkia-chat-sources-chips',
  });

  const visibleSources = sources.slice(0, MAX_VISIBLE_SOURCES);

  for (const source of visibleSources) {
    const isExternal = !source.vaultPath;
    const chip = chipsContainer.createEl('button', {
      cls: `relinkia-chat-source-chip${isExternal ? ' relinkia-chat-source-chip--external' : ''}`,
    });
    setIcon(chip, isExternal ? 'globe' : 'file-text');
    chip.createEl('span', { text: source.title });
    chip.addEventListener('click', () => callbacks.onSourceClick(source.title));
  }

  if (sources.length > MAX_VISIBLE_SOURCES) {
    chipsContainer.createEl('span', {
      cls: 'relinkia-chat-sources-more',
      text: t('conversation.sourcesMore', { count: sources.length - MAX_VISIBLE_SOURCES }),
    });
  }
}

/**
 * Scrolle le conteneur de messages vers le bas.
 */
export function scrollToBottom(container: HTMLElement): void {
  container.scrollTop = container.scrollHeight;
}
