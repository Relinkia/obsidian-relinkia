import { Modal } from 'obsidian';
import type RelinkiaPlugin from '../main';
import { ImportProgressModal } from './import-progress-modal';
import { t } from '../i18n';

export class ImportPrepModal extends Modal {
  private readonly plugin: RelinkiaPlugin;
  private eligibleCount = 0;
  private excludedCount = 0;
  private modifiedCount: number | null = null;
  private isIncremental = false;

  constructor(plugin: RelinkiaPlugin) {
    super(plugin.app);
    this.plugin = plugin;
  }

  async onOpen(): Promise<void> {
    const isIncremental = !!this.plugin.settings.lastImportDate && this.plugin.noteMapping.size > 0;
    this.titleEl.setText(
      t(isIncremental ? 'import.prep.title.update' : 'import.prep.title.prepare')
    );

    this.contentEl.createEl('p', { text: t('import.prep.analyzing') });

    const allMarkdown = this.plugin.app.vault.getMarkdownFiles();
    const eligible = this.plugin.fileResolver.getEligibleFiles();

    this.eligibleCount = eligible.length;
    this.excludedCount = allMarkdown.length - eligible.length;
    this.isIncremental = isIncremental;

    if (isIncremental) {
      const modified = await this.plugin.fileResolver.getModifiedFilesSinceLastSync();
      this.modifiedCount = modified.length;
    }

    this.contentEl.empty();
    this.renderSummary();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderSummary(): void {
    const toImportCount = this.isIncremental ? (this.modifiedCount ?? 0) : this.eligibleCount;

    if (this.isIncremental && this.modifiedCount !== null) {
      this.contentEl.createEl('p', {
        text: t('import.prep.modified', { count: this.modifiedCount }),
      });
      const alreadyUpToDate = this.eligibleCount - this.modifiedCount;
      if (alreadyUpToDate > 0) {
        this.contentEl.createEl('p', {
          cls: 'mod-muted',
          text: t('import.prep.upToDate', { count: alreadyUpToDate }),
        });
      }
    } else {
      this.contentEl.createEl('p', {
        text: t('import.prep.eligible', { count: this.eligibleCount }),
      });
    }

    if (this.excludedCount > 0) {
      this.contentEl.createEl('p', {
        cls: 'mod-muted',
        text: t('import.prep.excluded', { count: this.excludedCount }),
      });
    }

    this.contentEl.createEl('p', { text: this.estimateDuration(toImportCount) });

    if (toImportCount === 0) {
      this.contentEl.createEl('p', {
        cls: 'mod-warning',
        text: t(this.isIncremental ? 'import.prep.nothingToUpdate' : 'import.prep.noEligible'),
      });
    }

    const btnContainer = this.contentEl.createDiv({ cls: 'modal-button-container' });

    const launchBtn = btnContainer.createEl('button', {
      text: t(this.isIncremental ? 'import.prep.update' : 'import.prep.start'),
      cls: 'mod-cta',
    });
    launchBtn.disabled = toImportCount === 0;
    launchBtn.addEventListener('click', () => {
      this.close();
      new ImportProgressModal(this.plugin).open();
      // startImport() est appelé dans ImportProgressModal.onOpen()
    });

    btnContainer.createEl('button', { text: t('common.cancel') }).addEventListener('click', () => {
      this.close();
    });
  }

  /** Ligne « Estimation : … » complète (une phrase par cas, sans fragment inséré — TS-006). */
  private estimateDuration(noteCount: number): string {
    if (noteCount === 0) return t('import.prep.estimate.none');
    const seconds = Math.ceil(noteCount / 50) * 0.5;
    if (seconds < 60) return t('import.prep.estimate.underMinute');
    const minutes = Math.ceil(seconds / 60);
    return t('import.prep.estimate.minutes', { count: minutes });
  }
}
