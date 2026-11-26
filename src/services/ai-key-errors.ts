import { t } from '../i18n';

/**
 * IMP-136 (CA6, CA9) — Codes d'erreur stables renvoyés par l'API pour la clé personnelle
 * (BYOK) et le plafond anti-abus. Le plugin les traduit (en/fr) au lieu d'afficher le texte
 * français de l'API ; les textes disent la cause et où corriger, sans proposer d'offre.
 */
export type AiKeyErrorCode =
  | 'BYOK_KEY_MISSING'
  | 'BYOK_KEY_REJECTED'
  | 'BYOK_PROVIDER_CREDIT_EXHAUSTED'
  | 'GESTURE_ABUSE_CAP_REACHED';

/** Message traduit pour un code connu, `null` sinon (l'appelant garde son message habituel). */
export function aiKeyErrorMessage(code: unknown): string | null {
  switch (code as AiKeyErrorCode) {
    case 'BYOK_KEY_MISSING':
      return t('byok.error.keyMissing');
    case 'BYOK_KEY_REJECTED':
      return t('byok.error.keyRejected');
    case 'BYOK_PROVIDER_CREDIT_EXHAUSTED':
      return t('byok.error.creditExhausted');
    case 'GESTURE_ABUSE_CAP_REACHED':
      return t('byok.error.abuseCap');
    default:
      return null;
  }
}

/** Lit le code d'une réponse JSON d'erreur (`error`) ou d'un événement SSE (`code`). */
export function aiKeyErrorFromBody(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const record = body as { error?: unknown; code?: unknown };
  return aiKeyErrorMessage(record.code) ?? aiKeyErrorMessage(record.error);
}

/** Erreur dont le message est destiné à l'utilisateur tel quel (déjà traduit). */
export class UserFacingAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingAiError';
  }
}
