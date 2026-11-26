import { ItemView, WorkspaceLeaf } from 'obsidian';
import type RelinkiaPlugin from '../main';
import { DiscoveriesViewRenderer } from './discoveries-view-renderer';
import type { TabContext } from './tab-renderer';
import { t } from '../i18n';

export const DECOUVERTES_VIEW_TYPE = 'relinkia-decouvertes';

/**
 * Vue Obsidian indépendante pour les Découvertes.
 * S'ouvre dans un leaf de l'éditeur principal (comme le graphe).
 * Le rendu est délégué à DiscoveriesViewRenderer (réutilisé depuis EPIC-058).
 * EPIC-059 — TS-001
 */
export class DecouvertesView extends ItemView {
  private plugin: RelinkiaPlugin;
  private renderer: DiscoveriesViewRenderer | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: RelinkiaPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return DECOUVERTES_VIEW_TYPE;
  }

  getDisplayText(): string {
    return t('discoveries.view.title');
  }

  getIcon(): string {
    return 'lightbulb';
  }

  async onOpen(): Promise<void> {
    const { contentEl } = this;
    contentEl.empty();

    const ctx: TabContext = {
      plugin: this.plugin,
      getApiClient: () => this.plugin.apiClient,
      getNoteContextService: () => null,
      getCurrentNoteId: () => undefined,
      getCurrentNoteTitle: () => '',
      getWebSocketService: () => this.plugin.wsService ?? null,
      setActiveTab: () => {
        /* no-op dans ItemView indépendante */
      },
      openDecouvertesView: () => {
        void this.plugin.openDecouvertesView();
      },
    };

    this.renderer = new DiscoveriesViewRenderer(ctx);
    this.renderer.render(contentEl);
    this.renderer.loadGlobal(); // Déclencher le chargement initial (vue globale, pas de note requise)
  }

  async onClose(): Promise<void> {
    this.renderer?.destroy();
    this.renderer = null;
  }
}
