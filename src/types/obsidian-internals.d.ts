// Membres d'Obsidian utilisés par le plugin mais absents des typages publics (`obsidian.d.ts`).
// EPIC-OBS-006 TS-008 : augmentation du module plutôt que `as any` ou `as unknown as`, que les
// règles typées de la revue de l'annuaire refusent. Chaque membre est déclaré OPTIONNEL : c'est
// une API interne, l'appelant la consomme de façon défensive (`?.()`).
import 'obsidian';

declare module 'obsidian' {
  interface WorkspaceLeaf {
    /** Rafraîchit le titre de l'onglet à partir de `getDisplayText()` de la vue (API interne). */
    updateHeader?(): void;
  }

  interface App {
    /** Gestionnaire de la fenêtre des paramètres (API interne). */
    setting?: {
      open?(): void;
      openTabById?(id: string): unknown;
    };
  }
}
