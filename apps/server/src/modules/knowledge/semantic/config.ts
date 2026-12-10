import { join } from 'node:path';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_DEFAULT } from '@hive/contracts';
import type { HiveConfig } from '../../../sdk.ts';
import { createWorkerBackend, type EmbeddingBackend, type EmbeddingBackendFactory } from './embedder.ts';
import { createFakeBackend } from './fake-embedder.ts';

export interface SemanticConfig {
  enabled: boolean;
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
