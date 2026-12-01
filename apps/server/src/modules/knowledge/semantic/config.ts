import { join } from 'node:path';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_DEFAULT } from '@hive/contracts';
import type { HiveConfig } from '../../../sdk.ts';
import { createWorkerBackend, type EmbeddingBackend, type EmbeddingBackendFactory } from './embedder.ts';
import { createFakeBackend } from './fake-embedder.ts';

/**
 * Server-wide switches of semantic search (`ctx.config.moduleEnv`, PLQ-530; read by the knowledge module):
 *
 * - `HIVE_EMBEDDINGS`            `on` (default) | `off` (no model, full-text only) | `fake` (dev/test)
 * - `HIVE_EMBEDDING_MODEL`       Hugging Face model id (default `Xenova/multilingual-e5-small`; must
 *                                produce 384-dim vectors; the column is vector(384))
 * - `HIVE_EMBEDDING_DTYPE`       ONNX weights: `q8` (default, ~120 MB) | `fp32` | `fp16` | `q4`
 * - `HIVE_EMBEDDINGS_OFFLINE=1`  never download; use only files already in `<HIVE_DATA_DIR>/models`
 * - `HIVE_EMBEDDING_MIN_SIMILARITY` default similarity floor of semantic hits (0..1)
 * - `HIVE_EMBEDDING_THREADS`     ONNX inference threads (default 2; 0 = all cores)
 * - `HIVE_EMBEDDING_CACHE_DIR`   model cache (default `<HIVE_DATA_DIR>/models`)
 *
 * In NODE_ENV=test embeddings are off unless a test installs a backend factory
 * (setEmbeddingBackendFactory) or sets HIVE_EMBEDDINGS=fake.
 * Per organization, admins can switch semantic search off (Knowledge → Search).
 */
export interface SemanticConfig {
  enabled: boolean;
  /** why it is off ('' when enabled) */
  reason: string;
  model: string;
  dtype: string;
  cacheDir: string;
  allowRemote: boolean;
  minSimilarity: number | null;
  threads: number;
}

const FACTORY_KEY = Symbol.for('hive.knowledge.embeddingBackendFactory');
type GlobalWithFactory = typeof globalThis & { [FACTORY_KEY]?: EmbeddingBackendFactory | null };

/**
 * Install a backend factory used by knowledge modules created afterwards (tests: a fake model).
 * Stored on globalThis so it works even when the module is loaded twice (dynamic import by URL).
 */
export function setEmbeddingBackendFactory(factory: EmbeddingBackendFactory | null): void {
  (globalThis as GlobalWithFactory)[FACTORY_KEY] = factory;
}

export function embeddingBackendFactory(): EmbeddingBackendFactory | null {
  return (globalThis as GlobalWithFactory)[FACTORY_KEY] ?? null;
}

const truthy = (v: string | undefined) => ['1', 'true', 'yes', 'on'].includes((v ?? '').trim().toLowerCase());

export function semanticConfig(config: Pick<HiveConfig, 'env' | 'dataDir'>, env: Readonly<Record<string, string | undefined>>): SemanticConfig {
  const mode = (env['HIVE_EMBEDDINGS'] ?? '').trim().toLowerCase();
  const minRaw = Number(env['HIVE_EMBEDDING_MIN_SIMILARITY']);
  const base = {
    model: env['HIVE_EMBEDDING_MODEL']?.trim() || EMBEDDING_MODEL_DEFAULT,
    dtype: env['HIVE_EMBEDDING_DTYPE']?.trim() || 'q8',
    cacheDir: env['HIVE_EMBEDDING_CACHE_DIR']?.trim() || join(config.dataDir, 'models'),
    allowRemote: !truthy(env['HIVE_EMBEDDINGS_OFFLINE']),
    threads: (() => {
      const n = Number(env['HIVE_EMBEDDING_THREADS']);
      return env['HIVE_EMBEDDING_THREADS'] && Number.isInteger(n) && n >= 0 && n <= 64 ? n : 2;
    })(),
    minSimilarity: Number.isFinite(minRaw) && minRaw >= 0 && minRaw <= 1 && env['HIVE_EMBEDDING_MIN_SIMILARITY'] ? minRaw : null,
  };
  if (['off', '0', 'false', 'no', 'disabled'].includes(mode)) return { ...base, enabled: false, reason: 'Turned off by the server admin (HIVE_EMBEDDINGS=off)' };
  if (config.env === 'test' && !embeddingBackendFactory() && mode !== 'fake') {
    return { ...base, enabled: false, reason: 'Turned off in tests' };
  }
  return { ...base, enabled: true, reason: '' };
}

/** The backend for a config: an installed factory, the fake model or the real one in a worker. */
export function createBackend(cfg: SemanticConfig, env: Readonly<Record<string, string | undefined>>): EmbeddingBackend {
  const factory = embeddingBackendFactory();
  if (factory) return factory();
  if ((env['HIVE_EMBEDDINGS'] ?? '').trim().toLowerCase() === 'fake') return createFakeBackend();
  return createWorkerBackend({
    model: cfg.model,
    cacheDir: cfg.cacheDir,
    dtype: cfg.dtype,
    allowRemote: cfg.allowRemote,
    threads: cfg.threads,
    dimensions: EMBEDDING_DIMENSIONS,
    ...(cfg.minSimilarity !== null ? { defaultMinSimilarity: cfg.minSimilarity } : {}),
  });
}
