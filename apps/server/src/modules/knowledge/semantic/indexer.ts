import type { Id } from '@hive/contracts';
import type { Db, Logger } from '../../../sdk.ts';
import { pgErrorCode, PG_FOREIGN_KEY_VIOLATION } from '../../../sdk.ts';
import { chunkDocument, chunkMemory, type Chunk } from './chunking.ts';
import { ModelUnavailableError, toSqlVector, type Embedder } from './embedder.ts';

interface DocSource {
  kind: 'doc';
  id: Id;
  orgId: Id;
  title: string;
  body: string;
  tags: string[];
  embedHash: string;
}
interface MemorySource {
  kind: 'memory';
  id: Id;
  orgId: Id;
  content: string;
  tags: string[];
  embedHash: string;
}
type Source = DocSource | MemorySource;

const FAILED_SOURCE_RETRY_MS = 30 * 60_000;

export interface SemanticIndexerDeps {
  db: Db;
  log: Logger;
  embedder: Embedder | null;
  indexKey: string;
  batchSize: number;
  stopped(): boolean;
  emitStatus(orgId: Id): Promise<void>;
}

function chunksOf(source: Source): Chunk[] {
  return source.kind === 'doc' ? chunkDocument(source) : chunkMemory(source);
}

async function store(db: Db, indexKey: string, source: Source, chunks: Chunk[], vectors: Float32Array[]): Promise<boolean> {
  const docId = source.kind === 'doc' ? source.id : null;
  const memoryId = source.kind === 'memory' ? source.id : null;
  try {
    await db.begin(async (tx) => {
      if (docId) await tx`DELETE FROM knowledge_chunks WHERE doc_id = ${docId}`;
      else await tx`DELETE FROM knowledge_chunks WHERE memory_id = ${memoryId}`;
      for (const [i, chunk] of chunks.entries()) {
        await tx`
          INSERT INTO knowledge_chunks (org_id, doc_id, memory_id, chunk_index, content, embedding)
          VALUES (${source.orgId}, ${docId}, ${memoryId}, ${chunk.index}, ${chunk.content}, ${toSqlVector(vectors[i]!)}::vector)`;
      }
      if (docId) {
        await tx`
          INSERT INTO knowledge_embedding_state (org_id, doc_id, content_hash, index_key, chunks)
          VALUES (${source.orgId}, ${docId}, ${source.embedHash}, ${indexKey}, ${chunks.length})
          ON CONFLICT (doc_id) DO UPDATE SET content_hash = EXCLUDED.content_hash, index_key = EXCLUDED.index_key,
            chunks = EXCLUDED.chunks, indexed_at = now()`;
      } else {
        await tx`
          INSERT INTO knowledge_embedding_state (org_id, memory_id, content_hash, index_key, chunks)
          VALUES (${source.orgId}, ${memoryId}, ${source.embedHash}, ${indexKey}, ${chunks.length})
          ON CONFLICT (memory_id) DO UPDATE SET content_hash = EXCLUDED.content_hash, index_key = EXCLUDED.index_key,
            chunks = EXCLUDED.chunks, indexed_at = now()`;
      }
    });
    return true;
  } catch (err) {
    if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) return false;
    throw err;
  }
}

export function createSemanticIndexer(deps: SemanticIndexerDeps) {
  const { db, log, embedder, indexKey, batchSize, stopped, emitStatus } = deps;
  const failedUntil = new Map<Id, number>();
  const extraIndexers: ((embedder: Embedder) => Promise<number>)[] = [];

  function skipped(): Id[] {
    const now = Date.now();
    for (const [id, until] of failedUntil) if (until <= now) failedUntil.delete(id);
    return [...failedUntil.keys()];
  }

  async function staleSources(limit: number): Promise<Source[]> {
    const skip = skipped();
    const docs = await db<Omit<DocSource, 'kind'>[]>`
      SELECT d.id, d.org_id, d.title, d.body, d.tags, d.embed_hash
      FROM knowledge_docs d
      LEFT JOIN knowledge_settings ks ON ks.org_id = d.org_id
      LEFT JOIN knowledge_embedding_state s ON s.doc_id = d.id
      WHERE coalesce(ks.semantic_enabled, true)
        AND (s.id IS NULL OR s.content_hash <> d.embed_hash OR s.index_key <> ${indexKey})
        AND NOT (d.id = ANY(${skip}::uuid[]))
      ORDER BY (s.id IS NULL) DESC, d.updated_at DESC
      LIMIT ${limit}`;
    const room = limit - docs.length;
    const memories =
      room > 0
        ? await db<Omit<MemorySource, 'kind'>[]>`
            SELECT m.id, m.org_id, m.content, m.tags, m.embed_hash
            FROM knowledge_memories m
            LEFT JOIN knowledge_settings ks ON ks.org_id = m.org_id
            LEFT JOIN knowledge_embedding_state s ON s.memory_id = m.id
            WHERE coalesce(ks.semantic_enabled, true)
              AND (s.id IS NULL OR s.content_hash <> m.embed_hash OR s.index_key <> ${indexKey})
              AND NOT (m.id = ANY(${skip}::uuid[]))
            ORDER BY (s.id IS NULL) DESC, m.updated_at DESC
            LIMIT ${room}`
        : [];
    return [...docs.map((d) => ({ kind: 'doc' as const, ...d })), ...memories.map((m) => ({ kind: 'memory' as const, ...m }))];
  }

  async function indexBatch(limit = batchSize): Promise<number> {
    if (!embedder) return 0;
    const sources = await staleSources(limit);
    if (sources.length === 0) return 0;
    const touched = new Set<Id>();
    for (const source of sources) {
      if (stopped()) break;
      const chunks = chunksOf(source);
      let vectors: Float32Array[];
      try {
        vectors = await embedder.embedPassages(chunks.map((c) => c.embedText));
      } catch (err) {
        if (err instanceof ModelUnavailableError || !embedder.ready) throw err;
        log.warn({ err, source: source.kind, id: source.id }, 'embedding a knowledge source failed; skipped for now');
        failedUntil.set(source.id, Date.now() + FAILED_SOURCE_RETRY_MS);
        continue;
      }
      await store(db, indexKey, source, chunks, vectors);
      touched.add(source.orgId);
    }
    for (const orgId of touched) await emitStatus(orgId);
    return sources.length;
  }

  async function extraBatch(): Promise<number> {
    if (!embedder) return 0;
    for (const extra of extraIndexers) {
      if (stopped()) break;
      const n = await extra(embedder);
      if (n > 0) return n;
    }
    return 0;
  }

  async function drain(max = Infinity): Promise<number> {
    let total = 0;
    while (total < max && !stopped()) {
      let n = await indexBatch(Math.min(batchSize, max - total));
      if (n === 0) n = await extraBatch();
      if (n === 0) break;
      total += n;
    }
    return total;
  }

  function addIndexer(fn: (embedder: Embedder) => Promise<number>): void {
    extraIndexers.push(fn);
  }

  return { indexBatch, extraBatch, drain, addIndexer };
}
