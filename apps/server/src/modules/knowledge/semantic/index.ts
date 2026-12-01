import type { EmbedderPhase, Id, IsoDate, SemanticStatus } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { CHUNKER_VERSION, chunkDocument, chunkMemory, type Chunk } from './chunking.ts';
import { createBackend, semanticConfig, type SemanticConfig } from './config.ts';
import { Embedder, ModelUnavailableError, toSqlVector, type EmbedderOptions } from './embedder.ts';

export type { EmbedderPhase, SemanticStatus };

export interface SemanticSettings {
  semanticEnabled: boolean;
  updatedAt: IsoDate | null;
}

/** Why a query runs without the vector retriever. */
export type SemanticUnavailable = 'server-disabled' | 'org-disabled' | 'not-ready';

export type QueryVector = { ok: true; vector: string; minSimilarity: number } | { ok: false; reason: SemanticUnavailable };

export interface SemanticIndexOptions {
  config?: SemanticConfig;
  embedder?: EmbedderOptions;
  /** sources per indexer pass */
  batchSize?: number;
  /** idle re-check interval (also the retry interval after a model failure) */
  pollMs?: number;
  /** min. time between two status events of one org */
  statusThrottleMs?: number;
  /** wait this long for a query vector before falling back to full-text */
  queryTimeoutMs?: number;
}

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

const SETTINGS_TTL_MS = 15_000;
/** a source whose embedding failed (while the model works) is skipped for this long */
const FAILED_SOURCE_RETRY_MS = 30 * 60_000;

export type SemanticIndex = ReturnType<typeof createSemanticIndex>;

/**
 * Embedding index of the knowledge module: settings, background (re)indexing of documents and
 * memories into `knowledge_chunks`, query vectors and status. Stateless with respect to which
 * source needs work; that is always derived from `embed_hash` vs `knowledge_embedding_state`,
 * so edits made by any code path are picked up, and a restart simply continues.
 */
export function createSemanticIndex(ctx: Pick<ModuleContext, 'db' | 'bus' | 'log' | 'config'>, opts: SemanticIndexOptions = {}) {
  const { db, log } = ctx;
  const config = opts.config ?? semanticConfig(ctx.config, ctx.config.moduleEnv);
  const embedder = config.enabled ? new Embedder(createBackend(config, ctx.config.moduleEnv), opts.embedder) : null;
  const indexKey = embedder ? `${embedder.model}@${config.dtype}#c${CHUNKER_VERSION}` : '';
  const batchSize = opts.batchSize ?? 16;
  const pollMs = opts.pollMs ?? 60_000;
  const throttleMs = opts.statusThrottleMs ?? 2_000;
  const queryTimeoutMs = opts.queryTimeoutMs ?? 5_000;
  const minSimilarity = embedder ? (config.minSimilarity ?? embedder.defaultMinSimilarity) : 1;

  const settingsCache = new Map<Id, { value: SemanticSettings; at: number }>();
  const lastStatusAt = new Map<Id, number>();
  const failedUntil = new Map<Id, number>();
  let started = false;
  let stopped = false;
  let loop: Promise<void> | null = null;
  let again = false;
  let timer: NodeJS.Timeout | null = null;
  let wakeSleep: (() => void) | null = null;
  /** further sources embedded when documents and memories are up to date (code index) */
  const extraIndexers: ((embedder: Embedder) => Promise<number>)[] = [];

  // ---- settings -----------------------------------------------------------------------------------

  async function settings(orgId: Id): Promise<SemanticSettings> {
    const cached = settingsCache.get(orgId);
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;
    const [row] = await db<{ semanticEnabled: boolean; updatedAt: IsoDate }[]>`
      SELECT semantic_enabled, updated_at FROM knowledge_settings WHERE org_id = ${orgId}`;
    const value: SemanticSettings = { semanticEnabled: row?.semanticEnabled ?? true, updatedAt: row?.updatedAt ?? null };
    settingsCache.set(orgId, { value, at: Date.now() });
    return value;
  }

  async function setSettings(orgId: Id, input: { semanticEnabled: boolean }, userId: Id | null): Promise<SemanticSettings> {
    const [row] = await db<{ semanticEnabled: boolean; updatedAt: IsoDate }[]>`
      INSERT INTO knowledge_settings (org_id, semantic_enabled, updated_by)
      VALUES (${orgId}, ${input.semanticEnabled}, ${userId})
      ON CONFLICT (org_id) DO UPDATE SET semantic_enabled = EXCLUDED.semantic_enabled, updated_by = EXCLUDED.updated_by, updated_at = now()
      RETURNING semantic_enabled, updated_at`;
    const value: SemanticSettings = { semanticEnabled: row!.semanticEnabled, updatedAt: row!.updatedAt };
    settingsCache.set(orgId, { value, at: Date.now() });
    if (value.semanticEnabled) wake();
    await emitStatus(orgId, true);
    return value;
  }

  async function isEnabled(orgId: Id): Promise<boolean> {
    return !!embedder && (await settings(orgId)).semanticEnabled;
  }

  // ---- queries --------------------------------------------------------------------------------------

  async function queryVector(orgId: Id, text: string): Promise<QueryVector> {
    if (!embedder) return { ok: false, reason: 'server-disabled' };
    if (!(await settings(orgId)).semanticEnabled) return { ok: false, reason: 'org-disabled' };
    const vec = await embedder.embedQuery(text, queryTimeoutMs);
    if (!vec) return { ok: false, reason: 'not-ready' };
    return { ok: true, vector: toSqlVector(vec), minSimilarity };
  }

  // ---- indexing -------------------------------------------------------------------------------------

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

  function chunksOf(source: Source): Chunk[] {
    return source.kind === 'doc' ? chunkDocument(source) : chunkMemory(source);
  }

  /** Store chunks + state; false when the source disappeared meanwhile. */
  async function store(source: Source, chunks: Chunk[], vectors: Float32Array[]): Promise<boolean> {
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
      // 23503 = foreign key violation: the doc/memory was deleted while we were embedding it
      if ((err as { code?: string }).code === '23503') return false;
      throw err;
    }
  }

  /**
   * Embed up to `limit` stale sources. Returns how many were processed; throws when the model is
   * unavailable (the loop then waits for the next retry).
   */
  async function indexBatch(limit = batchSize): Promise<number> {
    if (!embedder) return 0;
    const sources = await staleSources(limit);
    if (sources.length === 0) return 0;
    const touched = new Set<Id>();
    for (const source of sources) {
      if (stopped) break;
      const chunks = chunksOf(source);
      let vectors: Float32Array[];
      try {
        vectors = await embedder.embedPassages(chunks.map((c) => c.embedText));
      } catch (err) {
        // model down → stop the batch (retried later); otherwise skip just this source for a while
        if (err instanceof ModelUnavailableError || !embedder.ready) throw err;
        log.warn({ err, source: source.kind, id: source.id }, 'embedding a knowledge source failed; skipped for now');
        failedUntil.set(source.id, Date.now() + FAILED_SOURCE_RETRY_MS);
        continue;
      }
      await store(source, chunks, vectors);
      touched.add(source.orgId);
    }
    for (const orgId of touched) await emitStatus(orgId);
    return sources.length;
  }

  /** One pass of the lower-priority indexers (only when documents and memories are done). */
  async function extraBatch(): Promise<number> {
    if (!embedder) return 0;
    for (const extra of extraIndexers) {
      if (stopped) break;
      const n = await extra(embedder);
      if (n > 0) return n;
    }
    return 0;
  }

  /** Index until nothing is stale (tests, admin "rebuild"). Returns the number of processed sources. */
  async function drain(max = Infinity): Promise<number> {
    let total = 0;
    while (total < max && !stopped) {
      let n = await indexBatch(Math.min(batchSize, max - total));
      if (n === 0) n = await extraBatch();
      if (n === 0) break;
      total += n;
    }
    return total;
  }

  async function runLoop(): Promise<void> {
    while (!stopped) {
      again = false;
      let idle = true;
      try {
        if (await embedder!.ensureLoaded()) {
          let n = await indexBatch();
          if (n === 0) n = await extraBatch();
          idle = n === 0;
        }
      } catch (err) {
        log.warn({ err }, 'semantic indexing failed; retrying later');
        idle = true;
      }
      if (stopped) break;
      if (!idle || again) {
        // yield between batches so queries and the event loop get their turn
        await new Promise((r) => setImmediate(r));
        continue;
      }
      await new Promise<void>((resolve) => {
        wakeSleep = resolve;
        timer = setTimeout(resolve, pollMs);
        timer.unref?.();
      });
      wakeSleep = null;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  }

  function wake(): void {
    if (!embedder || !started || stopped) return;
    again = true;
    wakeSleep?.();
  }

  function start(): void {
    if (!embedder || started || stopped) return;
    started = true;
    void embedder.ensureLoaded().then((ok) => {
      if (ok) log.info({ model: embedder.model }, 'embedding model ready');
      else log.warn({ model: embedder.model, error: embedder.lastError }, 'embedding model unavailable; full-text search only');
    });
    loop = runLoop().catch((err) => log.error({ err }, 'semantic indexer stopped'));
  }

  async function stop(): Promise<void> {
    stopped = true;
    wakeSleep?.();
    if (embedder) await embedder.close();
    await loop;
  }

  /** Forget the index state of an org → everything is re-embedded in the background. */
  async function reindex(orgId: Id): Promise<void> {
    await db`DELETE FROM knowledge_embedding_state WHERE org_id = ${orgId}`;
    wake();
    await emitStatus(orgId, true);
  }

  // ---- status ---------------------------------------------------------------------------------------

  function phase(): EmbedderPhase {
    if (!embedder) return 'disabled';
    const s = embedder.state;
    return s === 'closed' ? 'disabled' : s;
  }

  async function status(orgId: Id): Promise<SemanticStatus> {
    const s = await settings(orgId);
    const [row] = await db<{ total: number; indexed: number; chunks: number; updatedAt: IsoDate | null }[]>`
      SELECT
        (SELECT count(*) FROM knowledge_docs WHERE org_id = ${orgId})::int
          + (SELECT count(*) FROM knowledge_memories WHERE org_id = ${orgId})::int AS total,
        (SELECT count(*) FROM knowledge_docs d JOIN knowledge_embedding_state st ON st.doc_id = d.id
          WHERE d.org_id = ${orgId} AND st.content_hash = d.embed_hash AND st.index_key = ${indexKey})::int
          + (SELECT count(*) FROM knowledge_memories m JOIN knowledge_embedding_state st ON st.memory_id = m.id
          WHERE m.org_id = ${orgId} AND st.content_hash = m.embed_hash AND st.index_key = ${indexKey})::int AS indexed,
        (SELECT count(*) FROM knowledge_chunks WHERE org_id = ${orgId})::int AS chunks,
        (SELECT max(indexed_at) FROM knowledge_embedding_state WHERE org_id = ${orgId}) AS updated_at`;
    const total = row?.total ?? 0;
    const indexed = embedder ? (row?.indexed ?? 0) : 0;
    return {
      model: embedder?.model ?? config.model,
      dimensions: embedder?.dimensions ?? 384,
      ready: !!embedder?.ready,
      indexed,
      total,
      pending: embedder && s.semanticEnabled ? Math.max(0, total - indexed) : 0,
      lastError: embedder?.lastError ?? null,
      updatedAt: row?.updatedAt ?? null,
      available: !!embedder,
      unavailableReason: embedder ? '' : config.reason,
      enabled: s.semanticEnabled,
      phase: phase(),
      chunks: row?.chunks ?? 0,
    };
  }

  async function emitStatus(orgId: Id, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - (lastStatusAt.get(orgId) ?? 0) < throttleMs) return;
    lastStatusAt.set(orgId, now);
    try {
      const s = await status(orgId);
      await ctx.bus.emit('knowledge.embeddings.status', { orgId, status: s }, { audience: { org: orgId } });
    } catch (err) {
      log.debug({ err, orgId }, 'embedding status event failed');
    }
  }

  /** Register a lower-priority indexer (returns how many items it processed; 0 = nothing to do). */
  function addIndexer(fn: (embedder: Embedder) => Promise<number>): void {
    extraIndexers.push(fn);
  }

  return {
    config,
    embedder,
    addIndexer,
    indexKey,
    minSimilarity,
    settings,
    setSettings,
    isEnabled,
    queryVector,
    indexBatch,
    drain,
    start,
    stop,
    wake,
    reindex,
    status,
  };
}
