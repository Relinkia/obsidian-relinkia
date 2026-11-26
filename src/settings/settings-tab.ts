import { Notice, PluginSettingTab, Setting } from 'obsidian';
import type { App, ButtonComponent } from 'obsidian';
import type RelinkiaPlugin from '../main';
import type { UserMeResponse, UserPlan } from '../types/settings';
import { DEFAULT_SERVER_URL } from '../types/settings';
import type { ByokProvider } from '../types/byok';
import { SettingsApiService } from '../services/settings-api.service';
import { SessionExpiredError } from '../services/api-error';
import { ImportPrepModal } from '../modals/import-prep-modal';
import { ConfirmByokDisableModal } from '../modals/confirm-byok-disable-modal';
import type { AiProgressState } from '../services/import-progress-service';
import { getLocale, t } from '../i18n';
import type { PlainKey } from '../i18n';

/** Libellés et consoles des fournisseurs BYOK (messages de configuration de clé) */
const BYOK_PROVIDER_LABEL: Record<ByokProvider, string> = {
  anthropic: 'Anthropic',
  cohere: 'Cohere',
  voyageai: 'Voyage AI',
};
const BYOK_PROVIDER_CONSOLE: Record<ByokProvider, string> = {
  anthropic: 'console.anthropic.com',
  cohere: 'dashboard.cohere.com',
  voyageai: 'dash.voyageai.com',
};

/** Libellés lisibles pour chaque plan. BUG-176/T6: alignés sur le contrat réel backend (thinker/thinker_byok). */
const PLAN_LABELS: Record<UserPlan, string> = {
  free: 'Free',
  thinker: 'Thinker',
  thinker_byok: 'Thinker + BYOK',
};

/**
 * Libellés des statuts du traitement IA (TS-007) : table de CLÉS traduites à l'affichage (OBJ-8) ;
 * un statut inconnu est affiché tel quel.
 */
const AI_STATUS_LABEL_KEYS: Record<string, PlainKey> = {
  done: 'settings.aiProcessing.status.done',
  partial: 'settings.aiProcessing.status.partial',
  failed: 'settings.aiProcessing.status.failed',
};

function aiStatusLabel(status: string): string {
  const key = AI_STATUS_LABEL_KEYS[status];
  return key ? t(key) : status;
}

/**
 * Exemples techniques des champs de réglage (TS-007) : URL, motifs glob et noms de dossiers sont
 * des EXEMPLES DE DONNÉES saisies par l'utilisateur, identiques dans toutes les langues (comme les
 * chemins et les noms de notes) — insérés dans les libellés traduits par un paramètre.
 */
const SERVER_URL_EXAMPLE = 'http://localhost:3001/api';
const EXCLUDED_FOLDERS_EXAMPLE = ['templates', 'archives', 'private'];
const INCLUDED_FOLDERS_EXAMPLE = ['notes', 'journal', 'projects'];
const EXCLUDE_PATTERNS_EXAMPLE = ['**/*.excalidraw', 'Private/**'];

/** URL du dashboard de facturation. */
const BILLING_URL = 'https://app.relinkia.com/settings/billing';

export class RelinkiaSettingTab extends PluginSettingTab {
  plugin: RelinkiaPlugin;
  /** Service HTTP dédié au settings tab — créé une seule fois, réutilisé entre les appels. */
  private readonly settingsApi: SettingsApiService;
  /** Timer debounce pour éviter de déclencher reinitializeConnections() à chaque frappe (IMP-005). */
  private urlDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Unsubscribe du listener AI progress (IMP-023). */
  private aiProgressUnsub: (() => void) | null = null;

  constructor(app: App, plugin: RelinkiaPlugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.settingsApi = new SettingsApiService(plugin);
  }

  /**
   * Reconstruit complètement le panneau à chaque appel.
   * Pattern standard Obsidian : containerEl.empty() + rebuild.
   *
   * IMPORTANT : display() ne doit JAMAIS être appelé depuis un callback réseau
   * (refresh background, token refresh, etc.) — uniquement depuis les actions
   * utilisateur dans le panneau Settings (dropdown onChange, boutons), pour
   * éviter les boucles de re-render.
   */
  display(): void {
    // IMP-023 : désabonner le listener précédent avant rebuild
    this.aiProgressUnsub?.();
    this.aiProgressUnsub = null;

    const { containerEl } = this;
    containerEl.empty();

    if (!this.isAuthenticated()) {
      // État déconnecté : Login + Vault uniquement
      this.renderLoginSection(containerEl);
      this.renderVaultSection(containerEl);
      this.renderServerSection(containerEl);
    } else {
      // État connecté (Free / Premium / BYOK)
      // La distinction Free/Premium vs BYOK dans le contenu des sections
      // est déléguée à US-002 (renderAccountSection) et US-003 (renderAISection).
      this.renderAccountSection(containerEl);
      this.renderAISection(containerEl);
      this.renderVaultSection(containerEl);
      this.renderAiProcessingSection(containerEl);
      this.renderAdvancedSection(containerEl);
    }
  }

  // =========================================================
  // === Helpers d'état (T1) ===
  // =========================================================

  /** Retourne true si l'utilisateur est authentifié (accessToken non null). */
  private isAuthenticated(): boolean {
    return !!this.plugin.settings.accessToken;
  }

  /**
   * IMP-136 — L'offre de l'utilisateur est-elle Thinker + BYOK ? Seule cette offre fait
   * passer les gestes IA par la clé de l'utilisateur ; la section des clés lui est réservée.
   */
  private isByokPlan(): boolean {
    return this.plugin.settings.plan === 'thinker_byok';
  }

  /**
   * Retourne true si le mode BYOK est activé ET que l'offre est Thinker + BYOK (IMP-136 :
   * le toggle local seul ne suffit plus — un free ou un thinker ne voit pas la section).
   * Utilisé pour conditionner l'affichage des clés API dans renderAISection (US-003).
   */
  private isByokActive(): boolean {
    return this.isByokPlan() && this.plugin.settings.byokEnabled === true;
  }

  /**
   * IMP-136 — « Clé personnelle active » : offre Thinker + BYOK, mode activé ET clé Anthropic
   * enregistrée (masque local, resynchronisé avec /byok/status). Seul cas où la jauge de
   * gestes est masquée : sans clé, les gestes sont bloqués (428) et non illimités.
   */
  private isPersonalKeyActive(): boolean {
    return this.isByokActive() && this.plugin.settings.byokAnthropicMask !== null;
  }

  // =========================================================
  // === Sections conditionnelles (T2, T3, T4) ===
  // =========================================================

  /**
   * Section affichée quand l'utilisateur est déconnecté.
   * Implémentée par US-001 : formulaire login + lien inscription.
   */
  private renderLoginSection(containerEl: HTMLElement): void {
    // Sous-titre
    new Setting(containerEl).setName(t('settings.login.intro')).setDesc('');

    // Formulaire de login
    this.displayLoginForm(containerEl);

    // Lien "Créer un compte"
    const signupEl = containerEl.createDiv({ cls: 'relinkia-signup-link' });
    signupEl.createEl('span', { text: t('settings.login.noAccount') });
    signupEl.appendText(' ');
    const link = signupEl.createEl('a', {
      text: t('settings.login.signup'),
      attr: {
        href: 'https://app.relinkia.com/signup',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    });
    link.addEventListener('click', (e) => {
      e.preventDefault();
      window.open('https://app.relinkia.com/signup', '_blank');
    });
  }

  /**
   * Section affichée quand l'utilisateur est connecté (tous plans).
   * Implémente US-002 :
   *  - Email et plan de l'utilisateur
   *  - Jauge de crédits (plan Free/Premium) ou absence de jauge (BYOK)
   *  - Bouton "Gérer mon plan ↗" → navigateur externe
   *  - Bouton "Se déconnecter"
   *  - Refresh background du profil (non bloquant, sans re-render)
   */
  private renderAccountSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.account.heading')).setHeading();

    const { settings } = this.plugin;
    const email = settings.userEmail ?? t('settings.account.unknownUser');
    const plan = settings.plan;
    const planLabel = plan !== null ? (PLAN_LABELS[plan] ?? plan) : '—';

    // Email
    new Setting(containerEl).setName(t('settings.account.loggedInAs')).setDesc(email);

    // Plan actuel
    new Setting(containerEl).setName(t('settings.account.plan')).setDesc(planLabel);

    // Jauge de crédits — masquée seulement quand la clé personnelle est réellement active (IMP-136)
    if (!this.isPersonalKeyActive() && settings.credits !== null && settings.creditsMax !== null) {
      this.renderCreditsGauge(
        containerEl,
        settings.credits,
        settings.creditsMax,
        settings.resetDate
      );
    }

    // Boutons d'action
    new Setting(containerEl)
      .addButton((btn) =>
        btn.setButtonText(t('settings.account.managePlan')).onClick(() => {
          window.open(BILLING_URL);
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText(t('settings.account.logout'))
          .setWarning()
          .onClick(async () => {
            await this.logout();
          })
      );

    // Refresh background : non bloquant, sans re-render
    // Déclenché à l'ouverture du panneau — les données en cache sont déjà affichées.
    // Sur SessionExpiredError → logout silencieux (pattern US-001).
    this.refreshProfileBackground();
  }

  /**
   * Affiche la jauge de crédits restants avec couleur conditionnelle.
   *
   * Utilise les classes CSS existantes de styles.css (TS-004) :
   * .relinkia-credits-gauge, .relinkia-credits-label, .relinkia-credits-bar,
   * .relinkia-credits-fill, .relinkia-credits-fill--high/medium/low
   *
   * Couleur :
   *  - > 50% restants → --high (vert)
   *  - 20-50% restants → --medium (orange)
   *  - < 20% restants → --low (rouge)
   */
  private renderCreditsGauge(
    containerEl: HTMLElement,
    credits: number,
    creditsMax: number,
    resetDate: string | null
  ): void {
    const ratio = creditsMax > 0 ? credits / creditsMax : 0;
    const percentage = Math.round(ratio * 100);

    const fillModifier = this.getCreditsFillModifier(ratio);

    const gaugeEl = containerEl.createDiv({ cls: 'relinkia-credits-gauge' });

    // Ligne compteur
    const labelEl = gaugeEl.createDiv({ cls: 'relinkia-credits-label' });
    labelEl.createSpan({ text: t('settings.credits.left') });
    labelEl.createSpan({ text: `${credits} / ${creditsMax}` });

    // Barre de progression
    const barEl = gaugeEl.createDiv({ cls: 'relinkia-credits-bar' });
    const fillEl = barEl.createDiv({
      cls: `relinkia-credits-fill relinkia-credits-fill--${fillModifier}`,
    });
    fillEl.setCssProps({ '--rlk-credits-fill-width': `${percentage}%` });

    // Ligne de renouvellement (si resetDate présente et plan non BYOK)
    if (resetDate !== null) {
      const renewalText = this.formatRenewalText(resetDate);
      gaugeEl.createDiv({
        cls: 'relinkia-credits-label',
        text: renewalText,
      });
    }
  }

  /**
   * Détermine le modificateur CSS de couleur de la jauge selon le ratio.
   *
   * @param ratio - crédits restants / créditsMax (entre 0 et 1)
   * @returns 'high' | 'medium' | 'low'
   */
  private getCreditsFillModifier(ratio: number): 'high' | 'medium' | 'low' {
    if (ratio > 0.5) return 'high';
    if (ratio >= 0.2) return 'medium';
    return 'low';
  }

  /**
   * Formate le texte de renouvellement à partir d'une date ISO.
   * Calcule le nombre de jours entiers restants jusqu'à resetDate.
   *
   * Exemples (fr) : « Renouvellement dans 18 jours », « … dans 1 jour », « … aujourd'hui »
   * (clés `settings.credits.renewsIn` — pluriel — et `settings.credits.renewsToday`).
   *
   * @param resetDateIso - date ISO de renouvellement (ex: "2026-04-15T00:00:00.000Z")
   */
  private formatRenewalText(resetDateIso: string): string {
    const now = new Date();
    const reset = new Date(resetDateIso);
    const diffMs = reset.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays <= 0) return t('settings.credits.renewsToday');
    return t('settings.credits.renewsIn', { count: diffDays });
  }

  /**
   * Effectue un refresh du profil utilisateur en arrière-plan.
   *
   * Règles :
   * - NON bloquant (pas d'await dans renderAccountSection)
   * - PAS d'appel à this.display() après la mise à jour
   *   → les données fraîches seront visibles au prochain affichage
   * - Sur SessionExpiredError → logout silencieux (pattern US-001)
   *
   * @see US-002 CA6 — Mise à jour silencieuse des crédits
   */
  private refreshProfileBackground(): void {
    const service = this.plugin.settingsApiService;
    if (!service) return;

    service
      .getProfile()
      .then((profile: UserMeResponse) => {
        const { settings } = this.plugin;
        // BUG-176: lire le contrat réel (subscription.plan), retirer les champs fantômes
        if (profile.subscription?.plan != null) settings.plan = profile.subscription.plan;
        // credits/creditsMax/resetDate ne sont pas dans /users/me — alimentés par onQuotaExceeded (details du 429)
        settings.profileLastSynced = new Date().toISOString();
        void this.plugin.saveSettings();
        // IMP-136 — l'état de la clé Anthropic suit le serveur (clé ajoutée ou retirée ailleurs)
        if (settings.plan === 'thinker_byok') this.syncByokKeyStatus();
        // PAS de this.display() ici — éviter les boucles de re-render
      })
      .catch((err: unknown) => {
        if (err instanceof SessionExpiredError) {
          // Logout silencieux : invalider les tokens sans notification
          void this.silentLogout();
        }
        // Autres erreurs réseau : ignorées silencieusement (données en cache toujours affichées)
      });
  }

  /**
   * IMP-136 — Resynchronise le masque local de la clé Anthropic avec `/byok/status` :
   * clé absente côté serveur → masque effacé ; clé présente sans masque local (enregistrée
   * sur le web) → masque générique. Non bloquant ; erreurs ignorées.
   *
   * IMPL-FIXES FIX-5 — le toggle suit aussi le serveur : clé présente → mode BYOK activé, et le
   * panneau est reconstruit UNE fois pour l'afficher (rendu idempotent : au passage suivant
   * l'état est aligné, aucun nouveau rendu — pas de boucle). Clé absente → le toggle n'est pas
   * forcé (l'utilisateur qui vient de l'activer pour saisir sa clé le garde).
   */
  private syncByokKeyStatus(): void {
    const service = this.plugin.settingsApiService;
    if (!service) return;
    service
      .getByokStatus()
      .then((status) => {
        const { settings } = this.plugin;
        const configured = status.anthropic === 'configured';
        if (!configured) settings.byokAnthropicMask = null;
        else if (settings.byokAnthropicMask === null) settings.byokAnthropicMask = '••••••';
        const enable = configured && settings.byokEnabled !== true;
        if (enable) settings.byokEnabled = true;
        void this.plugin.saveSettings();
        if (enable) this.display();
      })
      .catch(() => {
        /* données en cache conservées */
      });
  }

  /**
   * Déconnexion silencieuse utilisée lors d'une SessionExpiredError background.
   * Invalide les tokens locaux et sauvegarde — sans Notice ni appel à display().
   * L'utilisateur verra l'état déconnecté au prochain affichage du panneau.
   */
  private async silentLogout(): Promise<void> {
    this.plugin.settings.accessToken = null;
    this.plugin.settings.refreshToken = null;
    await this.plugin.saveSettings();
  }

  /**
   * Section Intelligence artificielle — affichée quand connecté.
   * Implémente US-003 :
   *  - Toggle "Utiliser mes propres clés API (BYOK)" → handleByokToggle() + display()
   *  - Si BYOK inactif : texte informatif "L'IA est gérée par Relinkia"
   *  - Si BYOK actif : renderByokContainer() avec le champ de clé Anthropic
   *
   * @see US-003 CA1, CA2, CA6
   */
  private renderAISection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.ai.heading')).setHeading();

    if (!this.isByokActive()) {
      new Setting(containerEl).setName('').setDesc(t('settings.ai.managed'));
    }

    // IMP-136 — section des clés réservée à l'offre Thinker + BYOK : ailleurs, une ligne
    // explicative et la jauge restent affichées (aucune promesse d'illimité).
    if (!this.isByokPlan()) {
      new Setting(containerEl)
        .setName(t('settings.byok.name'))
        .setDesc(t('settings.byok.planRequired'));
      return;
    }

    new Setting(containerEl)
      .setName(t('settings.byok.name'))
      .setDesc(t('settings.byok.desc'))
      .addToggle((toggle) =>
        toggle.setValue(this.isByokActive()).onChange(async (value) => {
          await this.onByokToggleChange(value);
        })
      );

    if (this.isByokActive()) {
      this.renderByokContainer(containerEl);
    }
  }

  /**
   * IMP-136 (IMPL-FIXES FIX-5) — Changement du toggle BYOK par l'utilisateur. Activer : immédiat.
   * Désactiver supprime la clé Anthropic côté serveur et bloque les gestes de l'abonné (428) :
   * une modale de confirmation est d'abord ouverte ; confirmer → `handleByokToggle(false)` ;
   * annuler (ou fermer la modale) → clé conservée, panneau reconstruit avec le toggle activé.
   */
  private async onByokToggleChange(value: boolean): Promise<void> {
    if (value) {
      await this.handleByokToggle(true);
      return;
    }
    new ConfirmByokDisableModal(
      this.app,
      () => void this.handleByokToggle(false),
      () => this.display()
    ).open();
  }

  /**
   * Gère l'activation/désactivation du toggle BYOK (désactivation déjà confirmée).
   *
   * Activation (value = true) :
   *  - mode BYOK activé localement (aucun appel HTTP : le serveur suit la présence de la clé)
   *  - display() pour reconstruire la section avec les champs de clés
   *
   * Désactivation (value = false) :
   *  - DELETE /api/byok/keys/anthropic (soft failure)
   *  - GET /api/users/me pour récupérer le plan réel (Free/Premium)
   *  - Effacement des masques locaux
   *  - display() après retour de getProfile() (évite le flash jauge à 0)
   *
   * @see US-003 CA2, CA6
   */
  private async handleByokToggle(value: boolean): Promise<void> {
    const service = this.plugin.settingsApiService;
    if (!service) return;

    try {
      if (value) {
        // Activer le mode BYOK localement — le backend détermine isByok via byokConfig.isByok
        // (présence de clés chiffrées), pas via un plan. Aucun appel HTTP nécessaire ici.
        this.plugin.settings.byokEnabled = true;
        await this.plugin.saveSettings();
        this.display();
      } else {
        // Supprimer la clé côté serveur (ignoré si 404/503)
        await service.deleteByokKey('anthropic').catch(() => {
          /* soft failure */
        });

        // BUG-176: lire le contrat réel (subscription.plan), retirer les champs fantômes
        // Récupérer le plan réel AVANT display() pour éviter le flash
        const profile = await service.getProfile();
        if (profile.subscription?.plan != null)
          this.plugin.settings.plan = profile.subscription.plan;
        // credits/creditsMax/resetDate ne sont pas dans /users/me — alimentés par onQuotaExceeded (details du 429)

        // Effacer les masques locaux
        this.plugin.settings.byokEnabled = false;
        this.plugin.settings.byokAnthropicMask = null;

        await this.plugin.saveSettings();
        this.display();
      }
    } catch (err: unknown) {
      if (err instanceof SessionExpiredError) {
        await this.handleSessionExpired();
        return;
      }
      new Notice(t('settings.byok.toggleError'));
    }
  }

  /**
   * Affiche le container de configuration des clés API BYOK.
   * Visible uniquement quand isByokActive() === true.
   *
   * Structure :
   *  .relinkia-byok-container
   *    - renderKeyRow('anthropic', ...)
   *    - Notice de transparence .relinkia-byok-notice
   *  IMP-136 (Q2) : seule la clé Anthropic est demandée — embeddings (Voyage AI) et classement
   *  (Cohere) restent payés par Relinkia.
   *
   * @see US-003 CA3, CA4, CA5
   */
  private renderByokContainer(containerEl: HTMLElement): void {
    const byokEl = containerEl.createDiv({ cls: 'relinkia-byok-container' });

    this.renderKeyRow(
      byokEl,
      'anthropic',
      t('settings.byok.anthropicKey'),
      'sk-ant-...',
      this.plugin.settings.byokAnthropicMask
    );

    byokEl.createEl('p', {
      cls: 'relinkia-byok-notice',
      text: t('settings.byok.notice'),
    });
  }

  /**
   * Affiche une ligne de saisie de clé API BYOK pour un provider donné.
   *
   * Comportement :
   *  - Champ password avec placeholder = masque existant OU placeholder générique
   *  - Si masque existant : setDesc() avec le masque pour confirmation visuelle
   *  - Bouton "Configurer" → configureByokKey()
   *  - Règle : ne pas envoyer si keyValue contient '•' (masque non modifié)
   *
   * @param containerEl   - Container parent (.relinkia-byok-container)
   * @param provider      - 'anthropic' (seul fournisseur affiché)
   * @param label         - Libellé affiché
   * @param placeholder   - Placeholder si aucune clé configurée
   * @param existingMask  - Masque d'affichage depuis plugin.settings (null si absent)
   *
   * @see US-003 CA3, CA4, CA5
   */
  private renderKeyRow(
    containerEl: HTMLElement,
    provider: ByokProvider,
    label: string,
    placeholder: string,
    existingMask: string | null
  ): void {
    let keyValue = '';
    let inputEl: HTMLInputElement | null = null;

    const setting = new Setting(containerEl).setName(label);

    if (existingMask !== null) {
      setting.setDesc(t('settings.byok.keySet', { mask: existingMask }));
    }

    setting
      .addText((text) => {
        text.setPlaceholder(existingMask ?? placeholder).onChange((value) => {
          keyValue = value;
        });
        text.inputEl.type = 'password';
        inputEl = text.inputEl;
      })
      .addButton((btn) =>
        btn
          .setButtonText(t('settings.byok.configure'))
          .setCta()
          .onClick(async () => {
            // Règle métier : ne pas envoyer si le champ contient des bullets (masque non modifié)
            if (!keyValue || keyValue.includes('•')) {
              new Notice(t('settings.byok.enterNewKey'));
              return;
            }
            await this.configureByokKey(provider, keyValue, btn);
            keyValue = '';
            if (inputEl !== null) {
              inputEl.value = '';
            }
          })
      );
  }

  /**
   * Envoie la clé API au backend pour validation et persistance.
   *
   * Flux :
   *  1. Désactiver le bouton, afficher "Configuration..."
   *  2. PUT /api/byok/keys/:provider — valide ET sauvegarde
   *  3. Succès : maskKey() + mise à jour du masque local + saveSettings + Notice + display()
   *  4. Erreur HTTP 400 : Notice "clé invalide"
   *  5. Erreur HTTP 503 : Notice "validation indisponible"
   *  6. SessionExpiredError : handleSessionExpired()
   *
   * La clé en clair n'est JAMAIS persistée dans plugin.settings.
   *
   * @param provider  - 'anthropic' (seul fournisseur affiché)
   * @param apiKey    - Clé saisie par l'utilisateur
   * @param btn       - Référence au bouton pour feedback visuel
   *
   * @see US-003 CA3, CA4, CA7
   */
  private async configureByokKey(
    provider: ByokProvider,
    apiKey: string,
    btn: ButtonComponent
  ): Promise<void> {
    const service = this.plugin.settingsApiService;
    if (!service) return;

    const providerLabel = BYOK_PROVIDER_LABEL[provider];

    btn.setButtonText(t('settings.byok.configuring')).setDisabled(true);

    try {
      await service.saveByokKey(provider, apiKey);

      // Générer le masque local (la clé réelle n'est jamais persistée)
      const mask = this.maskKey(apiKey);
      if (provider === 'anthropic') {
        this.plugin.settings.byokAnthropicMask = mask;
      }
      await this.plugin.saveSettings();

      new Notice(t('settings.byok.saved', { provider: providerLabel }));
      this.display();
    } catch (err: unknown) {
      btn.setButtonText(t('settings.byok.configure')).setDisabled(false);

      if (err instanceof SessionExpiredError) {
        await this.handleSessionExpired();
        return;
      }

      if (err instanceof Error) {
        if (err.message.includes('HTTP 503')) {
          new Notice(t('settings.byok.unavailable'));
          return;
        }
        if (err.message.includes('HTTP 403')) {
          // IMP-136 — l'API refuse une clé hors offre Thinker + BYOK
          new Notice(t('settings.byok.planRequired'));
          return;
        }
        if (err.message.includes('HTTP 400')) {
          const consoleUrl = BYOK_PROVIDER_CONSOLE[provider];
          new Notice(t('settings.byok.invalid', { provider: providerLabel, console: consoleUrl }));
          return;
        }
      }

      new Notice(t('settings.byok.saveError', { provider: providerLabel }));
    }
  }

  /**
   * Génère un masque d'affichage pour une clé API.
   * Format : 6 premiers caractères + "-••••••" + 4 derniers caractères.
   *
   * Exemples :
   *  - "sk-ant-api03-xxxxxxxxxxxx1234" → "sk-ant-••••••1234"
   *  - "sk-proj-xxxxxxxxxxxx5678"      → "sk-pro-••••••5678"
   *
   * Si la clé est trop courte (≤ 10 chars) → retourne "••••••"
   *
   * La clé en clair ne doit jamais être persistée — ce masque est le seul
   * élément BYOK conservé dans data.json.
   *
   * @param key - Clé API en clair
   * @returns Masque d'affichage
   *
   * @see US-003 CA5, règle métier "Masquage"
   */
  private maskKey(key: string): string {
    if (key.length <= 10) return '••••••';
    const prefix = key.substring(0, 6);
    const suffix = key.substring(key.length - 4);
    return `${prefix}-••••••${suffix}`;
  }

  /**
   * Section Paramètres du vault — affichée dans tous les états (connecté et déconnecté).
   * Regroupe les sous-sections Dossiers, Synchronisation, Import et Analyse (connecté uniquement).
   */
  private renderVaultSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.vault.heading')).setHeading();
    this.renderFoldersSection(containerEl);
    this.renderSyncSection(containerEl);
    this.renderImportSection(containerEl);

    // === Paramètres d'analyse (US-004) ===
    // IMP-131 — sans le réglage « Langue d'analyse », la sous-section n'a de contenu que connecté :
    // pas d'en-tête vide à l'état déconnecté.
    if (!this.isAuthenticated()) return;
    new Setting(containerEl).setName(t('settings.analysis.heading')).setHeading();
    this.renderAnalysisSettings(containerEl);
  }

  /**
   * Paramètres d'analyse du vault (connecté) : fréquence, concepts max.
   * Appelée depuis renderVaultSection.
   * IMP-131 — le réglage « Langue d'analyse » est retiré : il n'était envoyé à aucune requête ;
   * la langue des réponses de l'IA se choisit dans l'onglet Conversation (préférence du compte).
   */
  private renderAnalysisSettings(containerEl: HTMLElement): void {
    // Fréquence d'analyse — connecté uniquement
    new Setting(containerEl)
      .setName(t('settings.analysis.frequency'))
      .setDesc(t('settings.analysis.frequency.desc'))
      .addDropdown((dropdown) =>
        dropdown
          .addOption('on_save', t('settings.analysis.frequency.onSave'))
          .addOption('manual', t('settings.analysis.frequency.manual'))
          .addOption('interval_15m', t('settings.analysis.frequency.interval15m'))
          .setValue(this.plugin.settings.analysisFrequency)
          .onChange(async (value) => {
            this.plugin.settings.analysisFrequency = value as 'on_save' | 'manual' | 'interval_15m';
            await this.plugin.saveSettings();
          })
      );

    // Concepts max par note — connecté uniquement
    new Setting(containerEl)
      .setName(t('settings.analysis.maxConcepts'))
      .setDesc(
        t('settings.analysis.maxConcepts.desc', { value: this.plugin.settings.maxConceptsPerNote })
      )
      .addSlider((slider) =>
        slider
          .setLimits(3, 15, 1)
          .setValue(this.plugin.settings.maxConceptsPerNote)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.maxConceptsPerNote = value;
            await this.plugin.saveSettings();
          })
      );
  }

  /**
   * Section Avancé — affichée uniquement quand connecté.
   * Contient : préférences d'affichage, toggle debug, bouton Réindexer (connecté uniquement),
   * notice de sécurité cloud (toujours), version du plugin (toujours).
   */
  private renderAdvancedSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.advanced.heading')).setHeading();
    this.renderServerSection(containerEl);
    this.renderDisplaySection(containerEl);

    // Toggle debug logs
    new Setting(containerEl)
      .setName(t('settings.debug.name'))
      .setDesc(t('settings.debug.desc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.debugLogs).onChange(async (value) => {
          this.plugin.settings.debugLogs = value;
          await this.plugin.saveSettings();
        })
      );

    // Bouton Réindexer — connecté uniquement
    if (this.isAuthenticated()) {
      new Setting(containerEl)
        .setName(t('settings.reindex.name'))
        .setDesc(t('settings.reindex.desc'))
        .addButton((btn) =>
          btn
            .setButtonText(t('settings.reindex.button'))
            .setWarning()
            .onClick(() => {
              try {
                this.plugin.reindexVault();
              } catch {
                new Notice(t('settings.reindex.unavailable'));
              }
            })
        );
    }

    // Notice sécurité cloud sync — toujours visible. Dossier réel du plugin : le dossier de
    // configuration d'Obsidian est paramétrable (`vault.configDir`, pas toujours `.obsidian`).
    containerEl.createEl('p', {
      text: t('settings.cloudNotice', {
        folder: `${this.app.vault.configDir}/plugins/${this.plugin.manifest.id}/`,
      }),
      cls: 'relinkia-byok-notice',
    });

    // Version du plugin — toujours visible
    containerEl.createEl('p', {
      text: t('settings.version', { version: this.plugin.manifest.version }),
      cls: 'relinkia-version',
    });
  }

  /**
   * Section serveur personnalisé — visible dans les 2 états (connecté et déconnecté).
   * Toggle pour afficher/masquer le champ URL. Par défaut masqué.
   * Quand décochée : URL réinitialisée à DEFAULT_SERVER_URL.
   * Quand modifiée : réinitialisation des connexions sans redémarrage.
   */
  private renderServerSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.server.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.server.custom'))
      .setDesc(t('settings.server.custom.desc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.useCustomServerUrl).onChange(async (value) => {
          this.plugin.settings.useCustomServerUrl = value;
          if (!value) {
            // Annuler tout debounce URL en cours avant de réinitialiser (IMP-005)
            if (this.urlDebounceTimer !== null) {
              clearTimeout(this.urlDebounceTimer);
              this.urlDebounceTimer = null;
            }
            this.plugin.settings.serverUrl = DEFAULT_SERVER_URL;
            this.plugin.reinitializeConnections();
          }
          await this.plugin.saveSettings();
          this.display();
        })
      );

    if (this.plugin.settings.useCustomServerUrl) {
      new Setting(containerEl)
        .setName(t('settings.server.url'))
        .setDesc(t('settings.server.url.desc', { example: SERVER_URL_EXAMPLE }))
        .addText((text) =>
          text
            .setPlaceholder(DEFAULT_SERVER_URL)
            .setValue(this.plugin.settings.serverUrl)
            .onChange(async (value) => {
              this.plugin.settings.serverUrl = value.trim() || DEFAULT_SERVER_URL;
              await this.plugin.saveSettings();
              // Debounce 500 ms : évite N instances zombies pour N frappes (IMP-005)
              if (this.urlDebounceTimer !== null) {
                clearTimeout(this.urlDebounceTimer);
              }
              this.urlDebounceTimer = setTimeout(() => {
                this.urlDebounceTimer = null;
                this.plugin.reinitializeConnections();
              }, 500);
            })
        )
        .addButton((btn) =>
          btn.setButtonText(t('settings.server.test')).onClick(async () => {
            btn.setButtonText(t('settings.server.testing')).setDisabled(true);
            await this.testConnection();
            btn.setButtonText(t('settings.server.test')).setDisabled(false);
          })
        );
    }
  }

  // =========================================================
  // === Sections internes (conservées depuis l'existant) ===
  // =========================================================

  private renderFoldersSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.folders.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.folders.mode'))
      .setDesc(t('settings.folders.mode.desc'))
      .addDropdown((dropdown) =>
        dropdown
          .addOption('exclude', t('settings.folders.mode.exclude'))
          .addOption('include_only', t('settings.folders.mode.includeOnly'))
          .setValue(this.plugin.settings.exclusionMode)
          .onChange(async (value) => {
            this.plugin.settings.exclusionMode = value as 'exclude' | 'include_only';
            await this.plugin.saveSettings();
            await this.handleExclusionChange();
            this.display();
          })
      );

    if (this.plugin.settings.exclusionMode === 'exclude') {
      new Setting(containerEl)
        .setName(t('settings.folders.excluded'))
        .setDesc(t('settings.folders.excluded.desc', { configDir: this.app.vault.configDir }))
        .addTextArea((text) =>
          text
            .setPlaceholder(EXCLUDED_FOLDERS_EXAMPLE.join('\n'))
            .setValue(this.plugin.settings.excludedFolders.join('\n'))
            .onChange(async (value) => {
              this.plugin.settings.excludedFolders = value
                .split('\n')
                .map((f) => f.trim())
                .filter((f) => f.length > 0);
              await this.plugin.saveSettings();
              await this.handleExclusionChange();
            })
        );
    } else {
      new Setting(containerEl)
        .setName(t('settings.folders.included'))
        .setDesc(t('settings.folders.included.desc'))
        .addTextArea((text) =>
          text
            .setPlaceholder(INCLUDED_FOLDERS_EXAMPLE.join('\n'))
            .setValue(this.plugin.settings.includedFolders.join('\n'))
            .onChange(async (value) => {
              this.plugin.settings.includedFolders = value
                .split('\n')
                .map((f) => f.trim())
                .filter((f) => f.length > 0);
              await this.plugin.saveSettings();
              await this.handleExclusionChange();
            })
        );
    }

    new Setting(containerEl)
      .setName(t('settings.folders.patterns'))
      .setDesc(
        t('settings.folders.patterns.desc', { example: EXCLUDE_PATTERNS_EXAMPLE.join(', ') })
      )
      .addTextArea((text) =>
        text
          .setPlaceholder(EXCLUDE_PATTERNS_EXAMPLE.join('\n'))
          .setValue(this.plugin.settings.excludePatterns.join('\n'))
          .onChange(async (value) => {
            this.plugin.settings.excludePatterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p.length > 0);
            await this.plugin.saveSettings();
            await this.handleExclusionChange();
          })
      );
  }

  /**
   * Détecte les notes du noteMapping devenues exclues après changement d'exclusions (CA1–CA4).
   * Retire les entrées impactées du noteMapping, persiste et rafraîchit la status bar.
   * Appelé après chaque sauvegarde d'un setting d'exclusion.
   */
  private async handleExclusionChange(): Promise<void> {
    const newlyExcluded: string[] = [];
    for (const [path] of this.plugin.noteMapping.entries()) {
      if (!this.plugin.fileResolver.isPathEligible(path)) {
        newlyExcluded.push(path);
      }
    }

    if (newlyExcluded.length === 0) return;

    for (const path of newlyExcluded) {
      this.plugin.noteMapping.delete(path);
    }
    await this.plugin.noteMapping.flush();

    new Notice(t('settings.folders.noLongerSynced', { count: newlyExcluded.length }));
    this.plugin.statusBar?.refresh();
  }

  private renderSyncSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.sync.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.sync.auto'))
      .setDesc(t('settings.sync.auto.desc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSyncEnabled).onChange(async (value) => {
          this.plugin.settings.autoSyncEnabled = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName(t('command.syncNow'))
      .setDesc(t('settings.sync.now.desc'))
      .addButton((btn) =>
        btn
          .setButtonText(t('settings.sync.now.button'))
          .setCta()
          .onClick(() => {
            if (!this.plugin.syncService) {
              new Notice(t('sync.notice.unavailable'));
              return;
            }
            this.plugin.syncService.syncNow();
            new Notice(t('sync.notice.started'));
          })
      );
  }

  private renderImportSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.import.heading')).setHeading();

    const { lastImportDate, lastImportCount } = this.plugin.settings;
    const isConnected = !!this.plugin.settings.accessToken;

    if (lastImportDate) {
      const date = new Date(lastImportDate).toLocaleDateString(getLocale(), {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      new Setting(containerEl)
        .setName(t('settings.import.last'))
        .setDesc(t('settings.import.last.desc', { date, count: lastImportCount }));
    } else {
      new Setting(containerEl).setName(t('settings.status')).setDesc(t('settings.import.never'));
    }

    new Setting(containerEl)
      .setName(lastImportDate ? t('settings.import.reimportVault') : t('command.importVault'))
      .setDesc(
        lastImportDate ? t('settings.import.reimport.desc') : t('settings.import.import.desc')
      )
      .addButton((btn) => {
        btn
          .setButtonText(
            lastImportDate
              ? t('settings.import.reimport.button')
              : t('settings.import.import.button')
          )
          .setCta()
          .setDisabled(!isConnected)
          .onClick(() => {
            new ImportPrepModal(this.plugin).open();
          });
        if (!isConnected) {
          btn.setTooltip(t('settings.import.loginRequired'));
        }
      });
  }

  private renderDisplaySection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.display.heading')).setHeading();

    new Setting(containerEl)
      .setName(t('settings.toulmin.name'))
      .setDesc(t('settings.toulmin.desc'))
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.useToulminTerminology).onChange(async (value) => {
          this.plugin.settings.useToulminTerminology = value;
          await this.plugin.saveSettings();
        })
      );
  }

  // =========================================================
  // === Méthodes d'auth (US-001) ===
  // =========================================================

  /**
   * Affiche le formulaire de login (état déconnecté).
   *
   * CA1 : champ email (type=email, autocomplete=email)
   * CA1 : champ mot de passe masqué (type=password, autocomplete=current-password)
   * CA1 : bouton "Se connecter"
   * CA4 : validation champs vides côté client, sans appel réseau
   * CA2 : feedback "Connexion..." + bouton désactivé pendant la requête
   * CA3 : effacement du mot de passe en cas d'identifiants incorrects (C9)
   */
  private displayLoginForm(containerEl: HTMLElement): void {
    let emailValue = '';
    let passwordValue = '';

    // Champ email
    new Setting(containerEl).setName(t('settings.login.email')).addText((text) => {
      text.setPlaceholder(t('settings.login.emailPlaceholder')).onChange((value) => {
        emailValue = value;
      });
      text.inputEl.type = 'email';
      text.inputEl.autocomplete = 'email';
    });

    // Champ mot de passe
    let passwordEl: HTMLInputElement | null = null;
    new Setting(containerEl).setName(t('settings.login.password')).addText((text) => {
      text.setPlaceholder('••••••••').onChange((value) => {
        passwordValue = value;
      });
      text.inputEl.type = 'password';
      text.inputEl.autocomplete = 'current-password';
      passwordEl = text.inputEl;
    });

    // Bouton connexion
    new Setting(containerEl).addButton((btn) => {
      btn
        .setButtonText(t('settings.login.submit'))
        .setCta()
        .onClick(async () => {
          // CA4 : validation champs vides avant requête
          if (!emailValue.trim() || !passwordValue) {
            new Notice(t('settings.login.missingFields'));
            return;
          }

          // CA2 : feedback visuel pendant la requête
          btn.setButtonText(t('settings.login.submitting')).setDisabled(true);

          try {
            await this.login(emailValue.trim(), passwordValue);
          } catch {
            // login() gère ses propres erreurs — ce catch ne devrait pas se produire
          } finally {
            // Rétablir le bouton en cas d'erreur (succès → display() reconstruit tout)
            btn.setButtonText(t('settings.login.submit')).setDisabled(false);
            // C9 : effacer le mot de passe du champ si la connexion a échoué
            if (!this.isAuthenticated()) {
              passwordValue = '';
              if (passwordEl) {
                passwordEl.value = '';
              }
            }
          }
        });
    });
  }

  async testConnection(): Promise<void> {
    const client = this.plugin.apiClient;
    if (!client) {
      new Notice(t('settings.server.noUrl'));
      return;
    }
    const ok = await client.healthCheck();
    if (ok) {
      new Notice(t('settings.server.ok'));
    } else {
      new Notice(t('settings.server.unreachable'));
    }
  }

  /**
   * Authentifie l'utilisateur via SettingsApiService.login().
   * Le mot de passe n'est jamais stocké dans plugin.settings (règle métier US-001).
   *
   * CA2 : succès → notice "Connecté !" + display() immédiat
   * CA3 : 401 → notice "Identifiants incorrects", mot de passe effacé par l'appelant
   * CA3 : timeout/réseau → "Impossible de se connecter. Vérifiez votre connexion internet."
   */
  async login(email: string, password: string): Promise<void> {
    if (!email || !password) {
      new Notice(t('settings.login.missingFields'));
      return;
    }

    try {
      await this.settingsApi.login(email, password);
      this.plugin.initApiClient();
      this.plugin.initWebSocket();
      new Notice(t('settings.login.success'));
      this.display();
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        // Ne devrait pas arriver au login, mais par sécurité
        new Notice(t('settings.login.invalidCredentials'));
        return;
      }

      const isAuthError = this.isLoginAuthError(error);
      if (isAuthError) {
        new Notice(t('settings.login.invalidCredentials'));
      } else {
        new Notice(t('settings.login.networkError'));
      }
    }
  }

  /**
   * Détermine si une erreur de login est une erreur d'authentification (401/403).
   * Utilisé pour distinguer "mauvais identifiants" vs "problème réseau/serveur".
   */
  private isLoginAuthError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    // SettingsApiService.login() lève `new Error('Login failed: 401')` sur 401
    return (
      error.message.includes('Login failed: 401') || error.message.includes('Login failed: 403')
    );
  }

  /**
   * Déconnecte l'utilisateur :
   * - Appel API logout (fire-and-forget, ignoré si erreur)
   * - Effacement des tokens et données de profil locaux
   * - Persistance immédiate
   * - Re-render display()
   *
   * CA5 : tous les tokens et données de profil sont effacés
   * CA5 : le mot de passe n'a jamais été persisté (géré par login())
   */
  async logout(): Promise<void> {
    try {
      const client = this.plugin.apiClient;
      if (client && this.plugin.settings.accessToken) {
        await client.post('auth/logout', {
          refreshToken: this.plugin.settings.refreshToken,
        });
      }
    } catch {
      // Ignorer les erreurs de déconnexion (le token peut être expiré)
    }
    this.clearSessionData();
    await this.plugin.saveSettings();
    this.plugin.initApiClient();
    this.plugin.initWebSocket();
    new Notice(t('settings.logout.done'));
    this.display();
  }

  /**
   * Logout silencieux déclenché par SessionExpiredError depuis une requête authentifiée.
   * Efface les tokens, sauvegarde, re-render sans appel API logout.
   * NE PAS appeler display() depuis un callback réseau background.
   * Appeler uniquement depuis une action utilisateur dans le panneau Settings.
   */
  async handleSessionExpired(): Promise<void> {
    this.clearSessionData();
    await this.plugin.saveSettings();
    this.plugin.initApiClient();
    this.plugin.initWebSocket();
    new Notice(t('settings.session.expired'));
    this.display();
  }

  /**
   * Efface tous les tokens et données de session locales.
   * Le mot de passe n'a jamais été persisté — non concerné.
   */
  private clearSessionData(): void {
    this.plugin.settings.accessToken = null;
    this.plugin.settings.refreshToken = null;
    this.plugin.settings.userEmail = null;
    this.plugin.settings.userName = null;
  }

  /**
   * Section "Traitement IA" — affiche soit la progression temps réel, soit le récap final.
   * S'abonne à ImportProgressService.onStateChange() pour les mises à jour en direct.
   * @see IMP-023
   */
  private renderAiProcessingSection(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t('settings.aiProcessing.heading')).setHeading();

    // Conteneur dédié au contenu de la section, pour pouvoir le ré-injecter
    // au gré des changements d'état (processing/finalized/idle) sans toucher
    // au heading ni aux sections suivantes.
    const contentEl = containerEl.createDiv();

    const progressService = this.plugin.importProgressService;
    if (!progressService) {
      this.renderAiIdleOrRecap(contentEl);
      return;
    }

    // Rendu initial
    this.renderAiState(contentEl, progressService.getState());

    // Abonnement temps réel (IMP-023 CA2)
    this.aiProgressUnsub = progressService.onStateChange((state) => {
      contentEl.empty();
      this.renderAiState(contentEl, state);
    });
  }

  private renderAiState(el: HTMLElement, state: AiProgressState): void {
    if (state.phase === 'processing') {
      this.renderAiProcessing(el, state);
    } else if (state.phase === 'finalized') {
      this.renderAiFinalizedFromPayload(el, state.payload);
    } else {
      this.renderAiIdleOrRecap(el);
    }
  }

  /**
   * Renders one labelled value as a Setting row, so it inherits the same
   * left-aligned layout, padding and themed background as the other
   * sections of the Relinkia settings tab.
   */
  private addAiInfoRow(el: HTMLElement, label: string, value: string): void {
    new Setting(el).setName(label).setDesc(value);
  }

  /**
   * Affichage temps réel pendant le traitement IA (CA1).
   */
  private renderAiProcessing(
    el: HTMLElement,
    state: { indexed: number; total: number; percent: number; etaSeconds: number | null }
  ): void {
    this.addAiInfoRow(el, t('settings.status'), t('settings.aiProcessing.running'));
    this.addAiInfoRow(
      el,
      t('settings.aiProcessing.progress'),
      t('settings.aiProcessing.progress.value', {
        indexed: state.indexed,
        total: state.total,
        percent: state.percent,
        count: state.total,
      })
    );

    if (state.etaSeconds !== null && state.etaSeconds > 0) {
      const etaText =
        state.etaSeconds >= 60
          ? t('settings.aiProcessing.duration.minSec', {
              min: Math.floor(state.etaSeconds / 60),
              sec: state.etaSeconds % 60,
            })
          : t('settings.aiProcessing.duration.sec', { sec: state.etaSeconds });
      this.addAiInfoRow(el, t('settings.aiProcessing.eta'), etaText);
    }

    // Barre de progression : attachée au controlEl d'une Setting pour
    // bénéficier du même cadre que les autres lignes.
    new Setting(el).setName(t('settings.aiProcessing.bar')).then((setting) => {
      const progress = setting.controlEl.createEl('progress', {
        cls: 'relinkia-progress-full',
      });
      progress.max = state.total;
      progress.value = state.indexed;
    });
  }

  /**
   * Affichage du récap depuis un payload finalized reçu en temps réel.
   */
  private renderAiFinalizedFromPayload(
    el: HTMLElement,
    payload: {
      status: string;
      notesIndexed: number;
      connectionsFound: number;
      conceptsExtracted: number;
      durationSec: number | null;
      notesFailed?: number;
      errorMessage?: string;
    }
  ): void {
    this.addAiInfoRow(el, t('settings.status'), aiStatusLabel(payload.status));

    if (payload.notesIndexed > 0)
      this.addAiInfoRow(el, t('settings.aiProcessing.notes'), String(payload.notesIndexed));
    if (payload.conceptsExtracted > 0)
      this.addAiInfoRow(el, t('settings.aiProcessing.concepts'), String(payload.conceptsExtracted));
    if (payload.connectionsFound > 0)
      this.addAiInfoRow(
        el,
        t('settings.aiProcessing.connections'),
        String(payload.connectionsFound)
      );
    if (payload.durationSec != null) {
      const min = Math.floor(payload.durationSec / 60);
      const sec = payload.durationSec % 60;
      this.addAiInfoRow(
        el,
        t('settings.aiProcessing.duration'),
        min > 0
          ? t('settings.aiProcessing.duration.minSec', { min, sec })
          : t('settings.aiProcessing.duration.sec', { sec })
      );
    }
    this.addAiInfoRow(el, t('settings.aiProcessing.date'), new Date().toLocaleString(getLocale()));

    if (payload.status === 'failed' && payload.errorMessage) {
      this.addAiInfoRow(el, t('settings.aiProcessing.error'), payload.errorMessage);
    }
  }

  /**
   * Affichage du récap depuis les settings persistées, ou "Aucun traitement" si vide (CA3, CA4).
   */
  private renderAiIdleOrRecap(el: HTMLElement): void {
    const {
      lastImportAiStatus,
      lastImportAiNotesIndexed,
      lastImportAiConnections,
      lastImportAiConcepts,
      lastImportAiDurationSec,
      lastImportAiDate,
    } = this.plugin.settings;

    if (!lastImportAiStatus) {
      new Setting(el).setName(t('settings.status')).setDesc(t('settings.aiProcessing.none'));
      return;
    }

    this.addAiInfoRow(el, t('settings.status'), aiStatusLabel(lastImportAiStatus));

    if (lastImportAiNotesIndexed > 0)
      this.addAiInfoRow(el, t('settings.aiProcessing.notes'), String(lastImportAiNotesIndexed));
    if (lastImportAiConcepts > 0)
      this.addAiInfoRow(el, t('settings.aiProcessing.concepts'), String(lastImportAiConcepts));
    if (lastImportAiConnections > 0)
      this.addAiInfoRow(
        el,
        t('settings.aiProcessing.connections'),
        String(lastImportAiConnections)
      );
    if (lastImportAiDurationSec != null) {
      const min = Math.floor(lastImportAiDurationSec / 60);
      const sec = lastImportAiDurationSec % 60;
      this.addAiInfoRow(
        el,
        t('settings.aiProcessing.duration'),
        min > 0
          ? t('settings.aiProcessing.duration.minSec', { min, sec })
          : t('settings.aiProcessing.duration.sec', { sec })
      );
    }
    if (lastImportAiDate) {
      this.addAiInfoRow(
        el,
        t('settings.aiProcessing.date'),
        new Date(lastImportAiDate).toLocaleString(getLocale())
      );
    }
  }
}
