import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { SearchMode, SearchRetriever } from './knowledge.ts';

export const EMBEDDING_MODEL_DEFAULT = 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMENSIONS = 384;
export const EMBEDDING_CHUNK_CHARS = 1500;
export const EMBEDDING_CHUNK_OVERLAP = 200;
export const HYBRID_RRF_K = 60;

export function embeddingInput(kind: 'query' | 'passage', text: string): string {
  return `${kind}: ${text.replace(/\s+/g, ' ').trim()}`;
}

export const searchModeSchema = z.enum(['fulltext', 'semantic', 'hybrid']) satisfies z.ZodType<SearchMode>;

export const searchOptionsSchema = z.object({
  mode: searchModeSchema.default('fulltext'),
  minScore: z.coerce.number().min(0).max(1).optional(),
});
export type SearchOptions = z.infer<typeof searchOptionsSchema>;

export interface EmbeddingIndexStatus {
  model: string;
  dimensions: number;
  ready: boolean;
  indexed: number;
  total: number;
  pending: number;
  lastError: string | null;
  updatedAt: IsoDate | null;
}

export type EmbedderPhase = 'disabled' | 'idle' | 'loading' | 'ready' | 'error';

export interface SemanticStatus extends EmbeddingIndexStatus {
  available: boolean;
  unavailableReason: string;
  enabled: boolean;
  phase: EmbedderPhase;
  chunks: number;
}

export type CodeRepoStatus = 'off' | 'no-repo' | 'queued' | 'syncing' | 'ready' | 'error';

export interface CodeRepoInfo {
  repoId?: Id;
  repoName?: string;
  repoSlug?: string;
  primary?: boolean;
  projectId: Id;
  projectName: string;
  source: string | null;
  branch: string | null;
  enabled: boolean;
  status: CodeRepoStatus;
  indexedCommit: string | null;
  files: number;
  bytes: number;
  chunks: number;
  embedded: number;
  skipped: Record<string, number>;
  truncated: boolean;
  lastError: string | null;
  lastSyncedAt: IsoDate | null;
}

export interface CodeIndexOverview {
  available: boolean;
  unavailableReason: string;
  semantic: boolean;
  intervalMinutes: number;
  limits: { maxFileKb: number; maxFiles: number; maxTotalMb: number };
  canManage: boolean;
  repos: CodeRepoInfo[];
  projects?: { id: Id; name: string }[];
}

export interface CodeSearchHit {
  id: string;
  projectId: Id;
  projectName: string;
  repoId?: Id;
  repoName?: string;
  repoSlug?: string;
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  snippet: string;
  snippetStartLine: number;
  commit: string | null;
  url: string | null;
  rank: number;
  score?: number;
  matchedBy?: SearchRetriever[];
}

export interface CodeSearchResult {
  hits: CodeSearchHit[];
  mode: SearchMode;
  fallback: 'server-disabled' | 'org-disabled' | 'not-ready' | null;
}

export interface CodeFileContent {
  projectId: Id;
  repoId?: Id;
  path: string;
  language: string;
  commit: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  content: string;
  url: string | null;
}

export interface MessageSearchHit {
  messageId: Id;
  channelId: Id;
  threadId: Id | null;
  snippet: string;
  score: number;
  createdAt: IsoDate;
}
