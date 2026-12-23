import type { Actor } from '../identity.ts';
import type { Id } from '../primitives.ts';
import type { KnowledgeDoc, KnowledgeDocType, KnowledgeScope, KnowledgeSearchHit, MemoryChange, MemoryItem, MemoryVisibility, SearchMode } from '../knowledge.ts';
import type { CodeFileContent, CodeSearchResult } from '../search.ts';

export interface KnowledgeSearchInput {
  orgId: Id;
  query: string;
  viewer: Actor;
  scopes?: KnowledgeScope['kind'][];
  projectId?: Id;
  types?: KnowledgeDocType[];
  limit?: number;
  actingUserId?: Id;
  mode?: SearchMode;
  minScore?: number;
}

export interface KnowledgeWriteInput {
  id?: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags?: string[];
  links?: Id[];
  author: Actor;
  expectedVersion?: number;
  message?: string;
  actingUserId?: Id;
}

export interface KnowledgeService {
  search(input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]>;
  write(input: KnowledgeWriteInput): Promise<KnowledgeDoc>;
  get(docId: Id): Promise<KnowledgeDoc | null>;
  readDoc(input: { docId: Id; viewer: Actor; actingUserId?: Id }): Promise<KnowledgeDoc | null>;
  forget(input: { orgId: Id; owner: { kind: 'user' | 'agent'; id: Id }; memoryId: Id; sharedOnly?: boolean }): Promise<boolean>;
  getMemory(input: { orgId: Id; owner: { kind: 'user' | 'agent'; id: Id }; memoryId: Id }): Promise<MemoryItem | null>;
  remember(input: {
    orgId: Id;
    owner: { kind: 'user' | 'agent'; id: Id };
    content: string;
    tags?: string[];
    visibility?: MemoryVisibility;
    projectId?: Id | null;
    sourceRunId?: Id | null;
    pendingFor?: Id;
    change?: MemoryChange;
  }): Promise<MemoryItem>;
  recall(input: {
    orgId: Id;
    owner: { kind: 'user' | 'agent'; id: Id };
    query?: string;
    limit?: number;
    mode?: SearchMode;
    sharedOnly?: boolean;
    projectId?: Id;
    pendingFor?: Id;
    withoutSuggestions?: boolean;
  }): Promise<MemoryItem[]>;
  guidelinesFor(projectId: Id | null, orgId: Id): Promise<{ docs: KnowledgeDoc[]; text: string }>;
  searchCode(input: CodeSearchInput): Promise<CodeSearchResult>;
  readCode(input: CodeReadInput): Promise<CodeFileContent | null>;
}

export interface CodeSearchInput {
  orgId: Id;
  query: string;
  viewer: Actor;
  actingUserId?: Id;
  projectId?: Id;
  repoId?: Id;
  repo?: string;
  language?: string;
  pathPrefix?: string;
  limit?: number;
  mode?: SearchMode;
}

export interface CodeReadInput {
  orgId: Id;
  viewer: Actor;
  actingUserId?: Id;
  projectId?: Id;
  repoId?: Id;
  repo?: string;
  path: string;
  startLine?: number;
  endLine?: number;
}
