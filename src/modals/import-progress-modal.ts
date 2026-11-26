import { Modal, Notice } from 'obsidian';
import type RelinkiaPlugin from '../main';
import type { ImportProgressEvent } from '../types/import-service';
import { ImportEndModal } from './import-end-modal';
import { t } from '../i18n';

export class ImportProgressModal extends Modal {
  private readonly plugin: RelinkiaPlugin;
  private readonly isResume: boolean;
  private processed = 0;
  private total = 0;
  private errors = 0;
  private errorMessages: string[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(plugin: RelinkiaPlugin, options: { isResume?: boolean } = {}) {
    super(plugin.app);
    this.plugin = plugin;
    this.isResume = options.isResume ?? false;
  }

  onOpen(): void {
    this.titleEl.setText(
      t(this.isResume ? 'import.progress.title.resume' : 'import.progress.title.running')
    );
    this.total = this.plugin.settings.importExpectedTotal ?? 0;
    this.render();

    if (!this.plugin.importService) {
      new Notice(t('import.progress.notConnected'));
      this.close();
      return;
    }

    // Souscrire aux événements AVANT de démarrer (éviter la race condition)
    this.unsubscribe = this.plugin.importService.onProgress((event) => {
      this.handleProgress(event);
    });

    // CA3 : si import déjà en cours (modal rouverte via status bar), ne pas redémarrer
    if (this.plugin.importService.isRunning) return;

    if (this.isResume) {
      void this.plugin.importService.resumeImport();
    } else {
      void this.plugin.importService.startImport();
    }
  }

  onClose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.contentEl.empty();
  }

  private handleProgress(event: ImportProgressEvent): void {
    this.processed = event.processed;
    this.total = event.total;
    this.errors = event.errors;

    if (event.type === 'error' && event.errorMessage) {
      this.errorMessages.push(event.errorMessage);
    }

    if (event.type === 'unauthorized') {
      this.plugin.statusBar?.clearImportProgress();
      this.close();
      new Notice(t('import.progress.sessionExpired'), 8000);
      return;
    }

    if (event.type === 'completed') {
      this.plugin.statusBar?.clearImportProgress();
      this.close();
      new ImportEndModal(this.plugin, {
        processed: this.processed,
        total: this.total,
        errors: this.errors,
      }).open();
      return;
    }

    if (event.type === 'cancelled') {
      this.plugin.statusBar?.clearImportProgress();
      this.close();
      new Notice(t('import.progress.cancelled'));
      return;
    }

    this.contentEl.empty();
    this.render();
  }

  private render(): void {
    const pct = this.total > 0 ? Math.round((this.processed / this.total) * 100) : 0;

    // Compteur principal
    this.contentEl.createEl('p', {
      text: t('import.progress.count', {
        processed: this.processed,
        total: this.total,
        percent: pct,
        count: this.total, // accord sur le total (« 1 / 1 note traitée »)
      }),
    });

    // Barre de progression HTML
    const progress = this.contentEl.createEl('progress', {
      cls: 'relinkia-progress-full',
    });
    progress.max = this.total;
    progress.value = this.processed;

    // Zone erreurs (accordion <details>/<summary>)
    if (this.errors > 0) {
      const details = this.contentEl.createEl('details');
      details.createEl('summary', { text: t('import.progress.errors', { count: this.errors }) });
      for (const msg of this.errorMessages) {
        details.createEl('p', { text: msg, cls: 'mod-warning' });
      }
    }

    // Boutons
    const btnContainer = this.contentEl.createDiv({ cls: 'modal-button-container' });

    btnContainer
      .createEl('button', { text: t('import.progress.minimize') })
      .addEventListener('click', () => {
        const statusBar = this.plugin.statusBar;
        if (statusBar && this.plugin.importService) {
          const plugin = this.plugin;
          const currentProcessed = this.processed;
          const currentTotal = this.total;

          // Background listener pour maintenir le status bar à jour après fermeture
          const bgUnsub = this.plugin.importService.onProgress((bgEvent) => {
            statusBar.setImportProgress(bgEvent.processed, bgEvent.total, () => {
              new ImportProgressModal(plugin).open();
            });
            if (bgEvent.type === 'completed' || bgEvent.type === 'cancelled') {
              statusBar.clearImportProgress();
              bgUnsub();
            }
          });

          // Affichage immédiat de l'état courant
          statusBar.setImportProgress(currentProcessed, currentTotal, () => {
            new ImportProgressModal(plugin).open();
          });
        }
        this.close();
      });

    const cancelBtn = btnContainer.createEl('button', {
      text: t('common.cancel'),
      cls: 'mod-warning',
    });
    cancelBtn.addEventListener('click', () => {
      if (confirm(t('import.progress.cancelConfirm'))) {
        this.plugin.importService?.cancelImport();
      }
    });
  }
}
