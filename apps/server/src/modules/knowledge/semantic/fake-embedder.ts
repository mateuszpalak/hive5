import { EMBEDDING_DIMENSIONS } from '@hive/contracts';
import type { EmbeddingBackend } from './embedder.ts';

/**
 * Deterministic stand-in for the real model (tests, `HIVE_EMBEDDINGS=fake` in dev): a hashed
 * bag of words over unaccented, lower-cased tokens with a tiny "meaning" layer — words listed in
 * `synonyms` share a concept, so `samochód` and `auto` end up close while sharing no letters.
 */
export interface FakeBackendOptions {
  dimensions?: number;
  /** word → concept (words with the same concept get the same dimension) */
  synonyms?: Record<string, string>;
  /** loading fails with this message */
  failLoad?: string;
  /** artificial latency of load/embed (ms) */
  loadDelayMs?: number;
  embedDelayMs?: number;
  model?: string;
  defaultMinSimilarity?: number;
}

export interface FakeBackend extends EmbeddingBackend {
  /** texts passed to embed(), in order */
  readonly calls: string[][];
  loads: number;
  failNextLoad: string | null;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function fakeTokens(text: string): string[] {
  return text
    .replace(/^(query|passage):\s*/i, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createFakeBackend(opts: FakeBackendOptions = {}): FakeBackend {
  const dims = opts.dimensions ?? EMBEDDING_DIMENSIONS;
  const synonyms = new Map(Object.entries(opts.synonyms ?? {}).map(([k, v]) => [fakeTokens(k)[0] ?? k, v]));
  const vector = (text: string): Float32Array => {
    const v = new Float32Array(dims);
    for (const tok of fakeTokens(text)) {
      const concept = synonyms.get(tok) ?? tok;
      v[fnv1a(concept) % dims]! += 1;
    }
    let norm = 0;
    for (const x of v) norm += x * x;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < v.length; i++) v[i]! /= norm;
    return v;
  };
  const backend: FakeBackend = {
    model: opts.model ?? 'fake/bag-of-words',
    dimensions: dims,
    defaultMinSimilarity: opts.defaultMinSimilarity ?? 0.2,
    calls: [],
    loads: 0,
    failNextLoad: opts.failLoad ?? null,
    async load() {
      if (opts.loadDelayMs) await sleep(opts.loadDelayMs);
      backend.loads += 1;
      if (backend.failNextLoad) {
        const msg = backend.failNextLoad;
        throw new Error(msg);
      }
    },
    async embed(texts) {
      if (opts.embedDelayMs) await sleep(opts.embedDelayMs);
      backend.calls.push([...texts]);
      return texts.map(vector);
    },
    async close() {},
  };
  return backend;
}
