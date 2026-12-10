import type { Id, IsoDate } from './primitives.ts';
import type { Actor } from './identity.ts';

export type KnowledgeScope = { kind: 'org'; orgId: Id } | { kind: 'project'; orgId: Id; projectId: Id } | { kind: 'user'; orgId: Id; userId: Id } | { kind: 'agent'; orgId: Id; agentId: Id };

export type KnowledgeDocType = 'note' | 'prd' | 'adr' | 'acceptance_criteria' | 'guideline' | 'artifact' | 'memory';

export interface KnowledgeDoc {
  id: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  links: Id[];
  author: Actor;
  version: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface KnowledgeSearchHit {
  doc: KnowledgeDoc;
  snippet: string;
  rank: number;
  score?: number;
  matchedBy?: SearchRetriever[];
}

export type SearchMode = 'fulltext' | 'semantic' | 'hybrid';
export type SearchRetriever = 'fulltext' | 'semantic';
export const SEARCH_MODES = ['fulltext', 'semantic', 'hybrid'] as const satisfies readonly SearchMode[];

export interface MemoryItem {
  id: Id;
  orgId: Id;
  owner: { kind: 'user' | 'agent'; id: Id };
  content: string;
  tags: string[];
  createdAt: IsoDate;
  visibility?: MemoryVisibility;
  projectId?: Id | null;
  sourceRunId?: Id | null;
  pendingFor?: Id | null;
}

export type MemoryVisibility = 'owner' | 'team' | 'pending';

export type PendingMemoryChoice = 'team' | 'personal' | 'discard';
export const PENDING_MEMORY_CHOICES = ['team', 'personal', 'discard'] as const satisfies readonly PendingMemoryChoice[];
