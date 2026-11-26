export const SessionStatus = {
  ACTIVE: 'active',
  PAUSED: 'paused',
  BACKGROUND: 'background',
  SAVED: 'saved',
  COMPLETED: 'completed',
  ARCHIVED: 'archived',
} as const;
export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus];

export const SessionType = {
  IMPLICIT: 'implicit',
  THOUGHT_THREAD: 'thought_thread',
  PROJECT: 'project',
  EXPLORATION: 'exploration',
} as const;
export type SessionType = (typeof SessionType)[keyof typeof SessionType];

export interface NavigationEntry {
  noteId: string;
  noteTitle: string;
  reason?: string;
  sourceNoteId?: string;
  timestamp: string;
  duration?: number;
}

export interface Session {
  _id: string;
  userId: string;
  spaceId: string;
  title: string;
  status: SessionStatus;
  type: SessionType;
  navigationHistory: NavigationEntry[];
  currentNoteId?: string;
  anchorNoteId?: string;
  startedAt: string;
  lastActivityAt: string;
  archivedAt?: string;
  notesVisited: number;
  totalDuration: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSessionDto {
  title: string;
  spaceId: string;
}

export interface UpdateSessionDto {
  title?: string;
  status?: SessionStatus;
}

export interface AddNavigationDto {
  noteId: string;
  noteTitle: string;
  reason?: string;
  sourceNoteId?: string;
}

export interface SessionsResponse {
  items: Session[];
  total: number;
}

export interface NavigationHistoryResponse {
  items: NavigationEntry[];
  total: number;
  limit: number;
  offset: number;
}
