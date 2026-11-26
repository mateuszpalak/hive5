import { z } from 'zod';
import type { Id, IsoDate, SearchMode } from './domain.ts';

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

/** What the embedding index looks like (Ustawienia → Wiedza, admin). */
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

/** Semantic chat search hit (chat module, `mode=semantic|hybrid`). */
export interface MessageSearchHit {
  messageId: Id;
  channelId: Id;
  threadId: Id | null;
  snippet: string;
  score: number;
  createdAt: IsoDate;
}
