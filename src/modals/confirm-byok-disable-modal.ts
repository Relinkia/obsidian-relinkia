import { Modal, type App } from 'obsidian';
import { t } from '../i18n';

/**
 * IMP-136 (IMPL-FIXES FIX-5) — Confirmation avant de désactiver le BYOK : la désactivation
 * supprime la clé Anthropic côté serveur, et les gestes IA d'un abonné Thinker + BYOK sont
 * alors bloqués jusqu'à l'ajout d'une nouvelle clé. Toute fermeture sans confirmation
 * (bouton Annuler, Échap, clic hors de la modale) appelle `onCancel` une seule fois.
 */
export class ConfirmByokDisableModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly onConfirm: () => void,
    private readonly onCancel: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(t('settings.byok.disableConfirm.title'));
    this.contentEl.createEl('p', { text: t('settings.byok.disableConfirm.body') });

    const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
    buttons.createEl('button', { text: t('common.cancel') }).addEventListener('click', () => {
      this.close();
    });
    buttons
      .createEl('button', { text: t('settings.byok.disableConfirm.confirm'), cls: 'mod-warning' })
      .addEventListener('click', () => {
        this.settled = true;
        this.close();
        this.onConfirm();
      });
  }

  onClose(): void {
    this.contentEl.empty();
    if (this.settled) return;
    this.settled = true;
    this.onCancel();
  }
}
