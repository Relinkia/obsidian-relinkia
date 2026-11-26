import { Modal } from 'obsidian';
import type RelinkiaPlugin from '../main';
import { t } from '../i18n';

export interface ImportEndStats {
  processed: number;
  total: number;
  errors: number;
}

export class ImportEndModal extends Modal {
  private readonly plugin: RelinkiaPlugin;
  private readonly stats: ImportEndStats;

  constructor(plugin: RelinkiaPlugin, stats: ImportEndStats) {
    super(plugin.app);
    this.plugin = plugin;
    this.stats = stats;
  }

  onOpen(): void {
    const { processed, total, errors } = this.stats;
    const success = processed - errors;

    this.titleEl.setText(t('import.end.title', { count: processed }));

    // Récapitulatif
    this.contentEl.createEl('p', {
      text: t('import.end.success', { count: success, total }),
    });
    if (errors > 0) {
      this.contentEl.createEl('p', {
        cls: 'mod-warning',
        text: t('import.end.errors', { count: errors }),
      });
    }

    // Notice traitement IA asynchrone
    if (success > 0) {
      const aiNotice = this.contentEl.createEl('p', { cls: 'relinkia-import-ai-notice' });
      aiNotice.setText(t('import.end.aiNotice'));
    }

    // Toggle sync automatique
    const syncContainer = this.contentEl.createDiv({ cls: 'setting-item' });
    const syncInfo = syncContainer.createDiv({ cls: 'setting-item-info' });
    syncInfo.createEl('div', {
      cls: 'setting-item-name',
      text: t('import.end.autoSync'),
    });
    syncInfo.createEl('div', {
      cls: 'setting-item-description',
      text: this.plugin.settings.autoSyncEnabled
        ? t('import.end.autoSync.on')
        : t('import.end.autoSync.off'),
    });
    const syncControl = syncContainer.createDiv({ cls: 'setting-item-control' });
    const toggle = syncControl.createEl('input');
    toggle.type = 'checkbox';
    toggle.checked = this.plugin.settings.autoSyncEnabled;
    toggle.addEventListener('change', () => {
      this.plugin.settings.autoSyncEnabled = toggle.checked;
      void this.plugin.saveSettings();
    });

    // Boutons
    const btnContainer = this.contentEl.createDiv({ cls: 'modal-button-container' });

    const webAppUrl = this.plugin.settings.serverUrl.replace(/\/api\/?$/, '');
    if (webAppUrl) {
      btnContainer
        .createEl('button', { text: t('common.openInRelinkia') })
        .addEventListener('click', () => {
          window.open(webAppUrl, '_blank');
        });
    }

    btnContainer
      // IMP-023 : plus d'ouverture de modale IA — le suivi se fait via settings + status bar (CA6)
      .createEl('button', { text: t('import.end.done'), cls: 'mod-cta' })
      .addEventListener('click', () => {
        this.close();
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
