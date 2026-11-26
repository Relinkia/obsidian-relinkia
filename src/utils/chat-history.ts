import type { ChatHistoryEntry, ChatMessage } from '../types/chat-stream';

/**
 * BUG-821 — Bornes du champ `history` de `POST /api/ai/chat/stream`, alignées sur le schéma
 * serveur `ChatMessageDtoSchema` (apps/api/src/modules/ai/dto/chat.dto.ts) : au plus 500
 * messages, chacun d'au plus 10 000 caractères. Au-delà, l'API rejetterait toute la requête
 * (400) : le plugin borne donc lui-même ce qu'il envoie.
 */
export const MAX_HISTORY_MESSAGES = 500;
export const MAX_HISTORY_CONTENT_LENGTH = 10_000;

/**
 * BUG-821 — Taille maximale, en octets UTF-8, du corps JSON complet de `POST /ai/chat/stream`
 * (question, historique et autres champs). L'API n'accepte pas plus de 100 Ko de JSON :
 * `main.ts` crée l'application avec `{ rawBody: true }` sans limite propre, et le parseur
 * Express utilisé par Nest garde sa limite par défaut (`100kb` = 102 400 o). Au-delà, CHAQUE
 * question de la conversation serait rejetée en 413. 90 000 o laissent ≈ 12 % de marge.
 */
export const MAX_CHAT_REQUEST_BODY_BYTES = 90_000;

const utf8 = new TextEncoder();

function byteLength(text: string): number {
  return utf8.encode(text).length;
}

/** Invariant : l'historique envoyé au modèle commence par une question de l'utilisateur. */
function startAtFirstQuestion(entries: ChatHistoryEntry[]): ChatHistoryEntry[] {
  const firstUser = entries.findIndex((m) => m.role === 'user');
  return firstUser === -1 ? [] : entries.slice(firstUser);
}

/**
 * BUG-821 — Échanges précédents de la conversation affichée, à joindre à la question suivante,
 * comme le fait le web (`useAiChat`) : rôle et texte de chaque message, sans les sources ni les
 * citations. La longue conversation est résumée côté serveur (`ConversationCompressorService`,
 * même règle que le web) ; le plugin n'applique que les bornes de l'API (schéma ici, taille du
 * corps dans `fitHistoryToBodyBudget`).
 *
 * - messages vides ignorés (le modèle refuse un contenu vide) ;
 * - question sans réponse ignorée (relance après erreur, arrêt avant le premier mot) : le
 *   serveur ne l'a pas enregistrée et elle serait lue deux fois, ou mêlée à la suivante ;
 * - l'historique commence par une question (invariant ; utile après la coupe des plus anciens) ;
 * - texte tronqué à `MAX_HISTORY_CONTENT_LENGTH` caractères ;
 * - seuls les `MAX_HISTORY_MESSAGES` derniers messages sont gardés.
 */
export function buildChatHistory(messages: readonly ChatMessage[]): ChatHistoryEntry[] {
  const entries = messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_HISTORY_CONTENT_LENGTH) }));
  const answered = entries.filter(
    (m, i) => m.role === 'assistant' || entries[i + 1]?.role === 'assistant'
  );
  return startAtFirstQuestion(answered.slice(-MAX_HISTORY_MESSAGES));
}

/**
 * BUG-821 — Garde les messages les plus récents de `history` tels que le corps JSON complet
 * (`body` + `history`) tienne dans `maxBytes` octets UTF-8. `body` est le corps SANS `history`.
 * Calcul exact : le corps avec `history: []`, puis chaque message ajouté coûte sa sérialisation
 * et une virgule.
 */
export function fitHistoryToBodyBudget(
  body: Record<string, unknown>,
  history: readonly ChatHistoryEntry[],
  maxBytes: number = MAX_CHAT_REQUEST_BODY_BYTES
): ChatHistoryEntry[] {
  let size = byteLength(JSON.stringify({ ...body, history: [] }));
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const cost = byteLength(JSON.stringify(history[i])) + (start < history.length ? 1 : 0);
    if (size + cost > maxBytes) break;
    size += cost;
    start = i;
  }
  return startAtFirstQuestion(history.slice(start));
}
