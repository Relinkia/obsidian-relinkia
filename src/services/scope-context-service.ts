import type { RelinkiaApiClient } from './api-client';
import type { NoteScopeResponse, ScopeContextDto, DecisionListItem } from '../types/api-scope';

export class ScopeContextService {
  constructor(private readonly api: RelinkiaApiClient) {}

  async getNoteCanonicalInfo(
    noteId: string
  ): Promise<{ scope: string | null; docKey: string | null }> {
    const note = await this.api.get<NoteScopeResponse>(`notes/${noteId}`);
    return {
      scope: note.scope ?? null,
      docKey: note.docKey ?? null,
    };
  }

  async getScopeContext(scope: string, signal?: string): Promise<ScopeContextDto> {
    const params: Record<string, string | number | boolean | undefined> = {};
    if (signal) params['signal'] = signal;
    return this.api.get<ScopeContextDto>(`scopes/${scope}/context`, params);
  }

  async getScopeDecisions(scope: string): Promise<DecisionListItem[]> {
    return this.api.get<DecisionListItem[]>(`scopes/${scope}/decisions`);
  }
}
