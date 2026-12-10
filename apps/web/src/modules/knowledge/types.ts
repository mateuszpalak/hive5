import type { Actor, Id, IsoDate, KnowledgeDoc, KnowledgeDocType, KnowledgeSearchHit, MemoryItem, SearchMode } from '@hive/contracts';

export type ScopeKind = 'org' | 'project' | 'user' | 'agent';
export type DocSource = 'hive' | 'marketplace';

export const DOC_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const satisfies readonly KnowledgeDocType[];

export type ScopeInput = { kind: 'org' } | { kind: 'project'; projectId: Id } | { kind: 'user' } | { kind: 'agent'; agentId: Id };

export interface DocSummary extends Omit<KnowledgeDoc, 'body'> {
  excerpt: string;
  source: DocSource;
  authorName: string;
}

export interface DocDetail {
  doc: KnowledgeDoc;
  source: DocSource;
  sourceSlug: string | null;
  sourceVersion: string | null;
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  links: DocSummary[];
  backlinks: DocSummary[];
}

export interface DocVersion {
  docId: Id;
  version: number;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  author: Actor;
  authorName: string;
  message: string;
  createdAt: IsoDate;
}

export interface TreeCount {
  scope: ScopeKind;
  projectId: Id | null;
  ownerId: Id | null;
  type: KnowledgeDocType;
  count: number;
}

export interface RulesOverview {
  projectId: Id;
  orgGuidelines: (DocSummary & { enabled: boolean })[];
  projectRules: DocSummary[];
  text: string;
  canManage: boolean;
}

export interface McpInfo {
  url: string;
  serverName: string;
  tools: { name: string; description: string }[];
}

export type { KnowledgeDoc, KnowledgeSearchHit, MemoryItem, SearchMode };

export type SemanticFallback = 'server-disabled' | 'org-disabled' | 'not-ready';

export interface SearchResponse {
  hits: KnowledgeSearchHit[];
  mode: SearchMode;
  fallback: SemanticFallback | null;
}

export interface MemoriesResponse {
  memories: MemoryItem[];
  mode: SearchMode;
  fallback: SemanticFallback | null;
}

export type { CodeFileContent, CodeIndexOverview, CodeRepoInfo, CodeRepoStatus, CodeSearchHit, CodeSearchResult, EmbedderPhase, SemanticStatus } from '@hive/contracts';

export interface DocFilters {
  scope?: ScopeKind | undefined;
  projectId?: Id | undefined;
  type?: KnowledgeDocType | undefined;
  tag?: string | undefined;
  q?: string | undefined;
  mode?: SearchMode | undefined;
}
