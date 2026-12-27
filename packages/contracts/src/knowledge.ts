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

export type SearchMode = (typeof SEARCH_MODES)[number];
export type SearchRetriever = 'fulltext' | 'semantic';
export const SEARCH_MODES = ['fulltext', 'semantic', 'hybrid'] as const;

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
  change?: MemoryChange | null;
}

export const MEMORY_CHANGE_KINDS = ['edit', 'remove'] as const;
export type MemoryChangeKind = (typeof MEMORY_CHANGE_KINDS)[number];

export interface MemoryChange {
  kind: MemoryChangeKind;
  memoryId: Id;
}

export type MemoryVisibility = 'owner' | 'team' | 'pending';

export type PendingMemoryChoice = (typeof PENDING_MEMORY_CHOICES)[number];
export const PENDING_MEMORY_CHOICES = ['team', 'personal', 'discard'] as const;
