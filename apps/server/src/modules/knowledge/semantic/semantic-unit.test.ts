import { describe, expect, it } from 'vitest';
import { HYBRID_RRF_K } from '@hive/contracts';
import { chunkDocument, chunkMemory, chunkText, markdownParagraphs } from './chunking.ts';
import { semanticConfig, setEmbeddingBackendFactory } from './config.ts';
import { Embedder, toSqlVector, type EmbeddingBackend } from './embedder.ts';
import { createFakeBackend, fakeTokens } from './fake-embedder.ts';
import { fuseRrf } from './rrf.ts';

const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe('chunking', () => {
  it('keeps short texts in one chunk', () => {
    expect(chunkText('Krótki tekst.')).toEqual(['Krótki tekst.']);
  });

  it('packs paragraphs up to the limit with overlap', () => {
    const paras = Array.from({ length: 12 }, (_, i) => `Akapit ${i} ${'słowo '.repeat(30).trim()}.`);
    const chunks = chunkText(paras.join('\n\n'), { maxChars: 600, overlap: 80 });
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(600);
    // every paragraph is present somewhere
    for (let i = 0; i < 12; i++) expect(chunks.some((c) => c.includes(`Akapit ${i} `))).toBe(true);
    // the next chunk starts with the tail of the previous one
    const tail = chunks[0]!.slice(-40).split(' ').slice(1).join(' ');
    expect(chunks[1]!.startsWith(tail.slice(0, 10))).toBe(true);
  });

  it('splits very long paragraphs by sentences and words', () => {
    const long = `${'Zdanie numer jeden jest długie. '.repeat(80)}${'x'.repeat(50)}`;
    const chunks = chunkText(long, { maxChars: 300, overlap: 50 });
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(300);
    const word = 'bez-spacji'.repeat(100);
    for (const c of chunkText(word, { maxChars: 200, overlap: 0 })) expect(c.length).toBeLessThanOrEqual(200);
  });

  it('caps the number of chunks', () => {
    const text = Array.from({ length: 500 }, (_, i) => `Akapit ${i} ${'a'.repeat(150)}`).join('\n\n');
    expect(chunkText(text, { maxChars: 200, maxChunks: 7 })).toHaveLength(7);
  });

  it('strips markdown but keeps paragraphs', () => {
    expect(markdownParagraphs('# Tytuł\n\nTekst **pogrubiony** i [link](/x).\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n- punkt')).toBe(
      'Tytuł\n\nTekst pogrubiony i link.\n\npunkt',
    );
  });

  it('adds title and tags to every embedded document chunk', () => {
    const body = Array.from({ length: 6 }, (_, i) => `Sekcja ${i}: ${'treść '.repeat(60)}`).join('\n\n');
    const chunks = chunkDocument({ title: 'Kolejka zadań', body, tags: ['backend', 'postgres'] }, { maxChars: 500 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const [i, c] of chunks.entries()) {
      expect(c.index).toBe(i);
      expect(c.embedText.startsWith('Kolejka zadań\n#backend #postgres\n\n')).toBe(true);
      expect(c.content).not.toContain('Kolejka zadań');
    }
  });

  it('indexes the title of an empty document', () => {
    expect(chunkDocument({ title: 'Pusta notatka', body: '  ', tags: [] })).toEqual([{ index: 0, content: 'Pusta notatka', embedText: 'Pusta notatka' }]);
  });

  it('chunks memories with their tags', () => {
    expect(chunkMemory({ content: 'Wolę TypeScript', tags: ['preferencje'] })).toEqual([{ index: 0, content: 'Wolę TypeScript', embedText: 'Wolę TypeScript\n#preferencje' }]);
  });
});

describe('reciprocal rank fusion', () => {
  it('rewards items found by both retrievers', () => {
    const fused = fuseRrf([
      { retriever: 'fulltext', ids: ['a', 'b', 'c'] },
      { retriever: 'semantic', ids: ['c', 'd', 'a'] },
    ]);
    expect(fused.map((f) => f.id)).toEqual(['a', 'c', 'b', 'd']);
    const a = fused[0]!;
    expect(a.matchedBy).toEqual(['fulltext', 'semantic']);
    expect(a.ranks).toEqual({ fulltext: 1, semantic: 3 });
    expect(a.rrf).toBeCloseTo(1 / (HYBRID_RRF_K + 1) + 1 / (HYBRID_RRF_K + 3));
    expect(fused.find((f) => f.id === 'd')!.matchedBy).toEqual(['semantic']);
  });

  it('normalizes scores to 0..1 and handles empty lists', () => {
    const both = fuseRrf([
      { retriever: 'fulltext', ids: ['x'] },
      { retriever: 'semantic', ids: ['x'] },
    ]);
    expect(both[0]!.score).toBeCloseTo(1);
    const one = fuseRrf([
      { retriever: 'fulltext', ids: [] },
      { retriever: 'semantic', ids: ['y', 'z'] },
    ]);
    expect(one[0]!.score).toBeCloseTo(1);
    expect(one[1]!.score).toBeLessThan(1);
    expect(fuseRrf([])).toEqual([]);
  });

  it('ignores duplicates within a list and breaks ties by best rank', () => {
    const fused = fuseRrf([
      { retriever: 'fulltext', ids: ['a', 'a', 'b'] },
      { retriever: 'semantic', ids: ['b', 'a'] },
    ]);
    expect(fused[0]!.ranks.fulltext).toBe(1);
    // a: 1/61 + 1/62, b: 1/62 + 1/61 → tie, both best rank 1 → first list order
    expect(fused.map((f) => f.id)).toEqual(['a', 'b']);
  });
});

describe('fake embedder', () => {
  it('maps synonyms to the same concept and is normalized', async () => {
    const fake = createFakeBackend({ synonyms: { samochód: 'car', auto: 'car' } });
    const [a, b, c] = await fake.embed(['query: Samochód', 'passage: auto', 'passage: rower']);
    expect(dot(a!, a!)).toBeCloseTo(1);
    expect(dot(a!, b!)).toBeCloseTo(1);
    expect(dot(a!, c!)).toBeCloseTo(0);
    expect(fakeTokens('passage: Żółć, łódź!')).toEqual(['zolc', 'lodz']);
  });
});

describe('Embedder', () => {
  it('returns null for queries until the model is ready, then caches them', async () => {
    const fake = createFakeBackend({ loadDelayMs: 20 });
    const e = new Embedder(fake);
    expect(e.state).toBe('idle');
    expect(await e.embedQuery('test')).toBeNull();
    expect(e.state).toBe('loading');
    expect(await e.ensureLoaded()).toBe(true);
    const v1 = await e.embedQuery('test');
    const v2 = await e.embedQuery('test');
    expect(v1).not.toBeNull();
    expect(v2).toBe(v1);
    expect(fake.calls).toEqual([['query: test']]);
  });

  it('batches passages and lets queries jump the queue', async () => {
    const fake = createFakeBackend({ embedDelayMs: 5 });
    const e = new Embedder(fake, { batchSize: 2 });
    await e.ensureLoaded();
    const passages = e.embedPassages(['a', 'b', 'c', 'd', 'e', 'f']);
    // let the first batch start, then ask a query
    await new Promise((r) => setTimeout(r, 1));
    const q = e.embedQuery('pilne');
    const [vectors] = await Promise.all([passages, q]);
    expect(vectors).toHaveLength(6);
    expect(fake.calls.map((c) => c.length)).toEqual([2, 1, 2, 2]);
    expect(fake.calls[1]).toEqual(['query: pilne']);
    expect(fake.calls[0]).toEqual(['passage: a', 'passage: b']);
  });

  it('remembers load errors and retries with backoff', async () => {
    let now = 1_000;
    const fake = createFakeBackend({ failLoad: 'brak sieci' });
    const e = new Embedder(fake, { retryMs: 100, maxRetryMs: 1000, now: () => now });
    expect(await e.ensureLoaded()).toBe(false);
    expect(e.state).toBe('error');
    expect(e.lastError).toBe('brak sieci');
    await expect(e.embedPassages(['x'])).rejects.toThrow('brak sieci');
    expect(fake.loads).toBe(1); // still within the backoff window
    now += 150;
    fake.failNextLoad = null;
    expect(await e.ensureLoaded()).toBe(true);
    expect(e.lastError).toBeNull();
    expect(fake.loads).toBe(2);
  });

  it('times out slow queries (search falls back to full-text)', async () => {
    const fake = createFakeBackend({ embedDelayMs: 200 });
    const e = new Embedder(fake);
    await e.ensureLoaded();
    expect(await e.embedQuery('wolno', 20)).toBeNull();
  });

  it('rejects queued work on close', async () => {
    const slow: EmbeddingBackend = { ...createFakeBackend({ embedDelayMs: 50 }) };
    const e = new Embedder(slow, { batchSize: 1 });
    await e.ensureLoaded();
    const p = e.embedPassages(['a', 'b']);
    await e.close();
    await expect(p).rejects.toThrow();
    expect(await e.ensureLoaded()).toBe(false);
  });
});

describe('semanticConfig', () => {
  const base = { env: 'production' as const, dataDir: '/data' };
  it('defaults to the multilingual e5 model cached in <dataDir>/models', () => {
    const c = semanticConfig(base, {});
    expect(c).toMatchObject({ enabled: true, model: 'Xenova/multilingual-e5-small', dtype: 'q8', cacheDir: '/data/models', allowRemote: true, minSimilarity: null });
  });
  it('can be switched off or made offline', () => {
    expect(semanticConfig(base, { HIVE_EMBEDDINGS: 'off' }).enabled).toBe(false);
    expect(semanticConfig(base, { HIVE_EMBEDDINGS_OFFLINE: '1' }).allowRemote).toBe(false);
    expect(semanticConfig(base, { HIVE_EMBEDDING_MIN_SIMILARITY: '0.7' }).minSimilarity).toBe(0.7);
    expect(semanticConfig(base, { HIVE_EMBEDDING_MIN_SIMILARITY: '7' }).minSimilarity).toBeNull();
  });
  it('is off in tests unless a backend factory is installed', () => {
    expect(semanticConfig({ env: 'test', dataDir: '/d' }, {}).enabled).toBe(false);
    setEmbeddingBackendFactory(() => createFakeBackend());
    try {
      expect(semanticConfig({ env: 'test', dataDir: '/d' }, {}).enabled).toBe(true);
    } finally {
      setEmbeddingBackendFactory(null);
    }
  });
});

describe('toSqlVector', () => {
  it('formats a pgvector literal', () => {
    expect(toSqlVector(new Float32Array([0.5, -1, 0]))).toBe('[0.5,-1,0]');
    expect(toSqlVector([Number.NaN, 1])).toBe('[0,1]');
  });
});
