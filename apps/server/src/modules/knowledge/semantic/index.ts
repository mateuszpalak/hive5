import type { EmbedderPhase, Id, SemanticStatus } from '@hive/contracts';
import type { KnowledgeContext } from '../settings.ts';
import { createWorkerLoop } from '../worker-loop.ts';
import { CHUNKER_VERSION } from './chunking.ts';
import { createBackend, semanticConfig, type SemanticConfig } from './config.ts';
import { Embedder, toSqlVector, type EmbedderOptions } from './embedder.ts';
import { createSemanticIndexer } from './indexer.ts';
import { createSemanticSettings, type SemanticSettings } from './settings.ts';
import { createSemanticStatus } from './status.ts';

export type { EmbedderPhase, SemanticStatus };
export type { SemanticSettings };

export type SemanticUnavailable = 'server-disabled' | 'org-disabled' | 'not-ready';

export type QueryVector = { ok: true; vector: string; minSimilarity: number } | { ok: false; reason: SemanticUnavailable };

export interface SemanticIndexOptions {
  config?: SemanticConfig;
  embedder?: EmbedderOptions;
  batchSize?: number;
  pollMs?: number;
  statusThrottleMs?: number;
  queryTimeoutMs?: number;
}

export type SemanticIndex = ReturnType<typeof createSemanticIndex>;

export function createSemanticIndex(ctx: Pick<KnowledgeContext, 'db' | 'bus' | 'log' | 'config' | 'settings'>, opts: SemanticIndexOptions = {}) {
  const { db, log } = ctx;
  const config = opts.config ?? semanticConfig(ctx.config, ctx.settings.embeddingsEnv);
  const embedder = config.enabled ? new Embedder(createBackend(config, ctx.settings.embeddingsEnv), opts.embedder) : null;
  const indexKey = embedder ? `${embedder.model}@${config.dtype}#c${CHUNKER_VERSION}` : '';
  const batchSize = opts.batchSize ?? 16;
  const queryTimeoutMs = opts.queryTimeoutMs ?? 5_000;
  const minSimilarity = embedder ? (config.minSimilarity ?? embedder.defaultMinSimilarity) : 1;

  let started = false;
  let stopped = false;
  let loop: Promise<void> | null = null;
  let again = false;
  const { settings, saveSettings } = createSemanticSettings(db);
  const { status, emitStatus } = createSemanticStatus({ ctx, config, embedder, indexKey, throttleMs: opts.statusThrottleMs ?? 2_000, settings });
  const indexer = createSemanticIndexer({ db, log, embedder, indexKey, batchSize, stopped: () => stopped, emitStatus });

  const worker = createWorkerLoop({
    pollMs: opts.pollMs ?? 60_000,
    stopped: () => stopped,
    step: async () => {
      again = false;
      let idle = true;
      try {
        if (await embedder!.ensureLoaded()) {
          let n = await indexer.indexBatch();
          if (n === 0) n = await indexer.extraBatch();
          idle = n === 0;
        }
      } catch (err) {
        log.warn({ err }, 'semantic indexing failed; retrying later');
        idle = true;
      }
      return !idle || again;
    },
  });

  function wake(): void {
    if (!embedder || !started || stopped) return;
    again = true;
    worker.wake();
  }

  return {
    config,
    embedder,
    addIndexer: indexer.addIndexer,
    indexKey,
    minSimilarity,
    settings,
    async setSettings(orgId: Id, input: { semanticEnabled: boolean }, userId: Id | null): Promise<SemanticSettings> {
      const value = await saveSettings(orgId, input, userId);
      if (value.semanticEnabled) wake();
      await emitStatus(orgId, true);
      return value;
    },
    async isEnabled(orgId: Id): Promise<boolean> {
      return !!embedder && (await settings(orgId)).semanticEnabled;
    },
    async queryVector(orgId: Id, text: string): Promise<QueryVector> {
      if (!embedder) return { ok: false, reason: 'server-disabled' };
      if (!(await settings(orgId)).semanticEnabled) return { ok: false, reason: 'org-disabled' };
      const vec = await embedder.embedQuery(text, queryTimeoutMs);
      if (!vec) return { ok: false, reason: 'not-ready' };
      return { ok: true, vector: toSqlVector(vec), minSimilarity };
    },
    indexBatch: indexer.indexBatch,
    drain: indexer.drain,
    start(): void {
      if (!embedder || started || stopped) return;
      started = true;
      void embedder.ensureLoaded().then((ok) => {
        if (ok) log.info({ model: embedder.model }, 'embedding model ready');
        else log.warn({ model: embedder.model, error: embedder.lastError }, 'embedding model unavailable; full-text search only');
      });
      loop = worker.run().catch((err) => log.error({ err }, 'semantic indexer stopped'));
    },
    async stop(): Promise<void> {
      stopped = true;
      worker.wake();
      if (embedder) await embedder.close();
      await loop;
    },
    wake,
    async reindex(orgId: Id): Promise<void> {
      await db`DELETE FROM knowledge_embedding_state WHERE org_id = ${orgId}`;
      wake();
      await emitStatus(orgId, true);
    },
    status,
  };
}
