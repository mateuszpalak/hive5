import type { Id, KnowledgeDoc, KnowledgeDocType, KnowledgeScopeKind, KnowledgeSearchHit, MemoryItem, SearchMode } from '@hive/contracts';

export type { KnowledgeScopeKind as ScopeKind, KnowledgeDocSource as DocSource } from '@hive/contracts';

export const DOC_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const satisfies readonly KnowledgeDocType[];

export type ScopeInput = { kind: 'org' } | { kind: 'project'; projectId: Id } | { kind: 'user' } | { kind: 'agent'; agentId: Id };

export type {
  KnowledgeDocSummary as DocSummary,
  KnowledgeDocDetail as DocDetail,
  KnowledgeDocVersion as DocVersion,
  KnowledgeTreeCount as TreeCount,
  KnowledgeRulesOverview as RulesOverview,
  KnowledgeMcpInfo as McpInfo,
  KnowledgeSemanticFallback as SemanticFallback,
  KnowledgeSearchResponse as SearchResponse,
  KnowledgeMemoriesResponse as MemoriesResponse,
} from '@hive/contracts';

export type { KnowledgeDoc, KnowledgeSearchHit, MemoryItem, SearchMode };

export type { CodeFileContent, CodeIndexOverview, CodeRepoInfo, CodeRepoStatus, CodeSearchHit, CodeSearchResult, EmbedderPhase, SemanticStatus } from '@hive/contracts';

export interface DocFilters {
  scope?: KnowledgeScopeKind | undefined;
  projectId?: Id | undefined;
  type?: KnowledgeDocType | undefined;
  tag?: string | undefined;
  q?: string | undefined;
  mode?: SearchMode | undefined;
}
