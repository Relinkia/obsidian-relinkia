import { setIcon } from 'obsidian';
import { getLocale, t } from '../i18n';

export interface ConversationListItem {
  _id: string;
  noteId?: string;
  title?: string;
  lastMessageAt: string;
  messageCount: number;
  preview: string;
}

export interface ConversationListCallbacks {
  onSelect: (conversationId: string) => void;
  onDelete: (conversationId: string) => void;
  onBack: () => void;
}

/**
 * Renders the conversation history list into the given container.
 * Replaces existing content.
 */
export function renderConversationList(
  container: HTMLElement,
  conversations: ConversationListItem[],
  callbacks: ConversationListCallbacks,
  activeConversationId?: string | null
): void {
  container.empty();

  // Header with back button
  const header = container.createDiv({ cls: 'relinkia-conv-list-header' });
  const backBtn = header.createEl('button', {
    cls: 'relinkia-conv-list-back-btn',
    attr: { 'aria-label': t('conversation.list.back') },
  });
  setIcon(backBtn, 'arrow-left');
  backBtn.addEventListener('click', () => callbacks.onBack());

  header.createEl('span', {
    cls: 'relinkia-conv-list-title',
    text: t('conversation.list.title'),
  });

  // List
  const list = container.createDiv({ cls: 'relinkia-conv-list' });

  if (conversations.length === 0) {
    list.createDiv({ cls: 'relinkia-conv-list-empty' }).createEl('p', {
      text: t('conversation.list.empty'),
    });
    return;
  }

  for (const conv of conversations) {
    const isActive = conv._id === activeConversationId;
    const item = list.createDiv({
      cls: `relinkia-conv-list-item${isActive ? ' relinkia-conv-list-item--active' : ''}`,
    });

    const content = item.createDiv({ cls: 'relinkia-conv-list-item-content' });
    content.addEventListener('click', () => callbacks.onSelect(conv._id));

    const title = conv.title || conv.preview || t('conversation.list.untitled');
    content.createEl('span', {
      cls: 'relinkia-conv-list-item-title',
      text: title.length > 80 ? title.slice(0, 80) + '…' : title,
    });

    const meta = content.createDiv({ cls: 'relinkia-conv-list-item-meta' });
    meta.createEl('span', {
      text: formatRelativeDate(conv.lastMessageAt),
    });
    meta.createEl('span', {
      text: t('conversation.list.messageCount', { count: conv.messageCount }),
    });

    // Delete button
    const deleteBtn = item.createEl('button', {
      cls: 'relinkia-conv-list-item-delete',
      attr: { 'aria-label': t('conversation.list.delete') },
    });
    setIcon(deleteBtn, 'trash-2');
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onDelete(conv._id);
    });
  }
}

/**
 * Renders a loading state in the conversation list container.
 */
export function renderConversationListLoading(
  container: HTMLElement,
  callbacks: { onBack: () => void }
): void {
  container.empty();

  const header = container.createDiv({ cls: 'relinkia-conv-list-header' });
  const backBtn = header.createEl('button', {
    cls: 'relinkia-conv-list-back-btn',
    attr: { 'aria-label': t('conversation.list.back') },
  });
  setIcon(backBtn, 'arrow-left');
  backBtn.addEventListener('click', () => callbacks.onBack());

  header.createEl('span', {
    cls: 'relinkia-conv-list-title',
    text: t('conversation.list.title'),
  });

  const list = container.createDiv({ cls: 'relinkia-conv-list' });
  const loading = list.createDiv({ cls: 'relinkia-conv-list-loading' });
  loading.createEl('span', { cls: 'relinkia-extracting-spinner' });
  loading.createEl('span', { text: t('common.loading') });
}

function formatRelativeDate(isoDate: string): string {
  const date = new Date(isoDate);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  // TS-003 : durées relatives et date formatées par Intl dans la langue de l'interface.
  const locale = getLocale();
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'short' });
  if (diffMins < 1) return t('common.justNow');
  if (diffMins < 60) return relative.format(-diffMins, 'minute');
  if (diffHours < 24) return relative.format(-diffHours, 'hour');
  if (diffDays < 7) return relative.format(-diffDays, 'day');
  return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}
