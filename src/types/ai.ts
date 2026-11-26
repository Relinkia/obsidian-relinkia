export interface ChatRequestDto {
  query: string;
  noteIds?: string[];
  sessionId?: string;
}

export interface ChatSource {
  noteId: string;
  noteTitle: string;
  excerpt: string;
  relevanceScore: number;
}

export interface ChatResponseDto {
  content: string;
  sources: ChatSource[];
  suggestedQuestions: string[];
}

export interface SemanticSearchResult {
  noteId: string;
  noteTitle: string;
  excerpt: string;
  score: number;
}

export interface SemanticSearchResponse {
  results: SemanticSearchResult[];
  total: number;
}
