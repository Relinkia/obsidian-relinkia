// --- Enums as const objects ---

export const NoteType = {
  FLEETING: 'fleeting',
  LITERATURE: 'literature',
  PERMANENT: 'permanent',
  INDEX: 'index',
  PROJECT: 'project',
  SYNTHESIS: 'synthesis',
  QUESTION: 'question',
} as const;
export type NoteType = (typeof NoteType)[keyof typeof NoteType];

export const NoteStatus = {
  DRAFT: 'draft',
  ACTIVE: 'active',
  MATURE: 'mature',
  ARCHIVED: 'archived',
} as const;
export type NoteStatus = (typeof NoteStatus)[keyof typeof NoteStatus];

export const EditMode = {
  FULL: 'full',
  ANNOTATIONS_ONLY: 'annotations_only',
  READ_ONLY: 'read_only',
} as const;
export type EditMode = (typeof EditMode)[keyof typeof EditMode];

export const ContentType = {
  SLATE: 'slate',
  EXCALIDRAW: 'excalidraw',
} as const;
export type ContentType = (typeof ContentType)[keyof typeof ContentType];

export type RelationType =
  | 'deepening'
  | 'example'
  | 'definition'
  | 'tension'
  | 'source'
  | 'inspiration'
  | 'question';

// --- Slate content ---

export interface SlateText {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  code?: boolean;
  highlight?: string;
}

export interface SlateNode {
  id?: string;
  type?: string;
  level?: number;
  url?: string;
  targetNoteId?: string;
  targetTitle?: string;
  conceptId?: string;
  conceptName?: string;
  confidence?: number;
  tagName?: string;
  children: (SlateText | SlateNode)[];
}

export interface NoteContent {
  version: number;
  nodes: SlateNode[];
}

export interface NoteContentInput {
  nodes: SlateNode[];
}

// --- Note sub-objects ---

export interface NoteMetadata {
  type: NoteType;
  status: NoteStatus;
  editMode: EditMode;
  wordCount: number;
  characterCount: number;
  tags: string[];
}

export interface NoteTimestamps {
  createdAt: string;
  updatedAt: string;
  lastViewedAt?: string;
}

export interface NoteSource {
  type: 'markdown' | 'pdf' | 'url' | 'epub' | 'docx' | 'book' | 'markdown_import';
  url?: string;
  title?: string;
  originalTitle?: string;
  author?: string;
  platform?: string;
  importedAt: string;
}

export interface OutgoingLink {
  targetNoteId: string;
  context?: string;
  relationType?: RelationType;
}

export interface ConceptRef {
  conceptId: string;
  text: string;
  confidence: number;
}

export interface NoteLinks {
  outgoing: OutgoingLink[];
  concepts: ConceptRef[];
}

export interface Section {
  id: string;
  type: 'heading' | 'paragraph' | 'list' | 'quote' | 'code';
  level?: number;
  text: string;
  blockIds: string[];
}

// --- Note entity ---

export interface Note {
  _id: string;
  userId: string;
  title: string;
  contentType: ContentType;
  content: NoteContent;
  sections: Section[];
  metadata: NoteMetadata;
  source?: NoteSource;
  links: NoteLinks;
  timestamps: NoteTimestamps;
  spaceId?: string | null;
  isFavorite: boolean;
}

// --- DTOs ---

export interface CreateNoteDto {
  title: string;
  contentType?: ContentType;
  content: NoteContentInput;
  type: NoteType;
  status?: NoteStatus;
  spaceId?: string;
  tags?: string[];
}

export interface UpdateNoteDto {
  title?: string;
  content?: NoteContentInput;
  type?: NoteType;
  status?: NoteStatus;
  spaceId?: string | null;
  isFavorite?: boolean;
  tags?: string[];
}

export interface FulltextSearchDto {
  q: string;
  type?: NoteType;
  status?: NoteStatus;
  limit?: number;
}

// --- Backlinks & outgoing ---

export interface BacklinkItem {
  _id: string;
  title: string;
  type: NoteType;
  updatedAt: string;
  context?: string;
  relationType?: RelationType;
}

export interface BacklinksResponse {
  items: BacklinkItem[];
  total: number;
  hasMore: boolean;
}

export interface OutgoingLinkItem {
  _id: string;
  title: string;
  type: NoteType;
  updatedAt: string;
  context?: string;
  relationType?: RelationType;
  /** Maturité du lien (raw, ai_typed, user_typed) */
  maturity?: string;
  /** IMP-118 — false = lien ajouté hors du texte de la note (absent du markdown) */
  inContent?: boolean;
  /** IMP-118 — true = retirable (garde serveur R6) ; « Retirer » masqué sinon */
  removable?: boolean;
  isOrphan?: boolean;
}

export interface OutgoingLinksResponse {
  items: OutgoingLinkItem[];
  total: number;
}
