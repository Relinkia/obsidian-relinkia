/** Minimal note response — scope and docKey fields */
export interface NoteScopeResponse {
  scope?: string | null;
  docKey?: string | null;
}

export interface ScopeInfoDto {
  name: string | null;
  exists: boolean;
  noteCount: number;
  decisionCount: number;
}

export interface CanonicalDocItem {
  docKey: string;
  title: string;
  updatedAt: string;
  /**
   * Similarité [0,1] en classement `relevance` ; `null` = score inconnu (pas encore de vecteur, ou
   * classement `recency`) — jamais « non pertinent ». Absent sur un serveur antérieur à
   * canonical-docs/0.5 (US-003 EPIC-084).
   */
  relevanceScore?: number | null;
  /** État d'indexation (canonical-docs/0.5, US-003 EPIC-084) ; absent sur un serveur antérieur. */
  embeddingStatus?: 'pending' | 'ready' | 'failed';
  supersededBy?: string;
  isDecision: boolean;
  /**
   * Type stocké de la note (canonical-docs/0.6, US-005 EPIC-084) : `canonicalDocs` ne liste plus
   * que les documents canoniques effectifs. Absent sur un serveur antérieur ; affichage facultatif.
   */
  type?: string;
}

export interface ScopeContextDto {
  scope: ScopeInfoDto;
  canonicalDocs: CanonicalDocItem[];
  canonicalDocsTruncated: boolean;
  canonicalDocsRanking: 'relevance' | 'recency';
}

export interface DecisionListItem {
  decisionKey: string;
  title: string;
  updatedAt: string;
  isSuperseded: boolean;
  supersededBy?: string;
}
