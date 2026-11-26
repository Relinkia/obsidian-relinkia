export type ConceptRelationType = 'broader' | 'narrower' | 'related' | 'opposite';

export interface RelatedConcept {
  conceptId: string;
  relationType: ConceptRelationType;
  strength: number;
}

export interface Concept {
  _id: string;
  userId: string;
  name: string;
  searchKey: string;
  aliases: string[];
  description?: string;
  parentConceptId?: string;
  relatedConcepts: RelatedConcept[];
  createdBy: 'user' | 'ai';
  createdAt: string;
  updatedAt: string;
}

export interface ConceptWithMentionCount extends Concept {
  mentionCount: number;
}

export interface ConceptsResponse {
  data: Concept[];
  total: number;
}

export interface ConceptSearchResponse {
  data: ConceptWithMentionCount[];
  total: number;
}
