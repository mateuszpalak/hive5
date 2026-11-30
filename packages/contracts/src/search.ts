import { z } from 'zod';
import type { Id, IsoDate, SearchMode, SearchRetriever } from './domain.ts';

/**
 * Semantic search (v2): local embeddings computed on the server with `@huggingface/transformers`
 * (ONNX, CPU) and stored in pgvector. No text leaves the server.
 *
 * e5 models expect a prefix: documents are embedded as `passage: <text>`, queries as
 * `query: <text>` (see embeddingInput). Vectors are L2-normalized, so cosine distance
 * (`<=>`, `vector_cosine_ops`) ranks them.
 */
export const EMBEDDING_MODEL_DEFAULT = 'Xenova/multilingual-e5-small';
export const EMBEDDING_DIMENSIONS = 384;
/** chunking of long documents before embedding (characters, overlap) */
export const EMBEDDING_CHUNK_CHARS = 1500;
export const EMBEDDING_CHUNK_OVERLAP = 200;
/** reciprocal rank fusion constant for hybrid search */
export const HYBRID_RRF_K = 60;

export function embeddingInput(kind: 'query' | 'passage', text: string): string {
  return `${kind}: ${text.replace(/\s+/g, ' ').trim()}`;
}

/** Query-string options of the search endpoints (`?q=…&mode=hybrid&minScore=0.3`). */
export const searchModeSchema = z.enum(['fulltext', 'semantic', 'hybrid']) satisfies z.ZodType<SearchMode>;

export const searchOptionsSchema = z.object({
  mode: searchModeSchema.default('fulltext'),
  /** semantic/hybrid: drop hits below this similarity (0..1) */
  minScore: z.coerce.number().min(0).max(1).optional(),
});
export type SearchOptions = z.infer<typeof searchOptionsSchema>;

/** What the embedding index looks like (Settings → Knowledge, admin). */
export interface EmbeddingIndexStatus {
  model: string;
  dimensions: number;
  /** model files downloaded and loaded */
  ready: boolean;
  /** documents/chunks with an up-to-date embedding vs. all */
  indexed: number;
  total: number;
  /** sources (documents + memories) that still need (re-)embedding */
  pending: number;
  lastError: string | null;
  updatedAt: IsoDate | null;
}

export type EmbedderPhase = 'disabled' | 'idle' | 'loading' | 'ready' | 'error';

/** GET /api/knowledge/semantic and the `knowledge.embeddings.status` event. */
export interface SemanticStatus extends EmbeddingIndexStatus {
  /** server-wide switch (HIVE_EMBEDDINGS) */
  available: boolean;
  /** why the server has semantic search off ('' when available) */
  unavailableReason: string;
  /** organization setting */
  enabled: boolean;
  phase: EmbedderPhase;
  /** stored vector chunks */
  chunks: number;
}

// ---------------------------------------------------------------------------------------------
// Code index (Knowledge → Code): source files of the repository connected to a project
// ---------------------------------------------------------------------------------------------

/**
 * - `off`       indexing not switched on for the project (admins opt in per project)
 * - `no-repo`   switched on, but the project has no repository (Settings → Projects)
 * - `queued`    waiting for the first / next sync
 * - `syncing`   fetching and chunking files
 * - `ready`     files of `indexedCommit` are searchable
 * - `error`     the last sync failed (`lastError`); the previous index, if any, stays searchable
 */
export type CodeRepoStatus = 'off' | 'no-repo' | 'queued' | 'syncing' | 'ready' | 'error';

export interface CodeRepoInfo {
  /**
   * PLQ-454 (D36): the repository (`project_repos.id`) this row describes. Absent on servers
   * before PLQ-454 (capability `code-index-repos`), where a row is a project.
   */
  repoId?: Id;
  /** name and slug of the repository (absent before PLQ-454) */
  repoName?: string;
  repoSlug?: string;
  /** the project's primary repository ("Primary"); absent before PLQ-454 */
  primary?: boolean;
  projectId: Id;
  projectName: string;
  /** owner/name, URL or server path of the connected repository (null = none configured) */
  source: string | null;
  /** branch that is indexed (default branch of the repository when not set on the project) */
  branch: string | null;
  enabled: boolean;
  status: CodeRepoStatus;
  indexedCommit: string | null;
  files: number;
  bytes: number;
  chunks: number;
  /** chunks with a vector (semantic search over code) */
  embedded: number;
  /** files left out, by reason: vendored (deps/build/lock/minified), unsupported (not code/text), size, binary, limit */
  skipped: Record<string, number>;
  /** the repository has more files than the server limit — only the first ones are indexed */
  truncated: boolean;
  lastError: string | null;
  lastSyncedAt: IsoDate | null;
}

/** GET /api/knowledge/code */
export interface CodeIndexOverview {
  /** server switch (HIVE_CODE_INDEX) */
  available: boolean;
  unavailableReason: string;
  /** vectors are computed for code too (semantic search on for the org and on the server) */
  semantic: boolean;
  /** how often enabled repositories are checked for new commits (0 = only on demand) */
  intervalMinutes: number;
  limits: { maxFileKb: number; maxFiles: number; maxTotalMb: number };
  canManage: boolean;
  /** one row per repository of the org's active projects (PLQ-454; before: one per project) */
  repos: CodeRepoInfo[];
  /** PLQ-454: the org's active projects, with or without repositories (absent before PLQ-454) */
  projects?: { id: Id; name: string }[];
}

export interface CodeSearchHit {
  /** chunk id */
  id: string;
  projectId: Id;
  projectName: string;
  /** PLQ-454: the repository of the file (absent before PLQ-454) */
  repoId?: Id;
  repoName?: string;
  repoSlug?: string;
  path: string;
  language: string;
  /** 1-based, inclusive line range of the matching chunk */
  startLine: number;
  endLine: number;
  symbol: string | null;
  /** a few lines of the chunk (around the first keyword hit) */
  snippet: string;
  snippetStartLine: number;
  commit: string | null;
  /** link to the lines on GitHub (GitHub repositories only) */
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
  /** PLQ-454: the repository the file was read from (absent before PLQ-454) */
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

/** Semantic chat search hit (chat module, `mode=semantic|hybrid`). */
export interface MessageSearchHit {
  messageId: Id;
  channelId: Id;
  threadId: Id | null;
  snippet: string;
  score: number;
  createdAt: IsoDate;
}
