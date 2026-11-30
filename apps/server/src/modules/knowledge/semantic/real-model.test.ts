import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMBEDDING_MODEL_DEFAULT, embeddingInput, type KnowledgeSearchHit } from '@hive/contracts';
import { REPO_ROOT } from '../../../sdk.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { setEmbeddingBackendFactory } from './config.ts';
import { createWorkerBackend } from './embedder.ts';
import type { SemanticStatus } from './index.ts';

/**
 * The real model (Xenova/multilingual-e5-small, ONNX q8) in a worker thread. Downloads ~120 MB on
 * first run, so it only runs with HIVE_TEST_REAL_EMBEDDINGS=1:
 *
 *   HIVE_TEST_REAL_EMBEDDINGS=1 npx vitest run --project server src/modules/knowledge/semantic/real-model.test.ts
 *
 * Model cache: HIVE_EMBEDDING_CACHE_DIR, default <repo>/data/models (kept between runs).
 */
const enabled = ['1', 'true', 'yes'].includes((process.env['HIVE_TEST_REAL_EMBEDDINGS'] ?? '').toLowerCase());
const cacheDir = process.env['HIVE_EMBEDDING_CACHE_DIR'] || resolve(REPO_ROOT, 'data/models');

const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe.runIf(enabled)('real embedding model', () => {
  let t: TestApp;
  let token: string;

  beforeAll(async () => {
    setEmbeddingBackendFactory(() => createWorkerBackend({ model: EMBEDDING_MODEL_DEFAULT, cacheDir, dtype: 'q8', allowRemote: true }));
    t = await createTestApp({ modules: ['knowledge'] });
    token = (await t.login('ala@example.com', 'Ala')).token;
  }, 600_000);
  afterAll(async () => {
    setEmbeddingBackendFactory(null);
    await t?.close();
  });

  it('embeds Polish and English into one space (worker thread)', async () => {
    const backend = createWorkerBackend({ model: EMBEDDING_MODEL_DEFAULT, cacheDir, dtype: 'q8', allowRemote: true });
    try {
      await backend.load();
      const [q, pl, en, other] = await backend.embed([
        embeddingInput('query', 'jak wdrożyć serwer na produkcję'),
        embeddingInput('passage', 'Wdrażanie: uruchom docker compose up na serwerze produkcyjnym'),
        embeddingInput('passage', 'How to deploy the server to production'),
        embeddingInput('passage', 'Spotkanie zespołu odbędzie się w piątek'),
      ]);
      expect(q).toHaveLength(384);
      expect(dot(q!, q!)).toBeCloseTo(1, 3);
      expect(dot(q!, pl!)).toBeGreaterThan(dot(q!, other!));
      expect(dot(q!, en!)).toBeGreaterThan(dot(q!, other!));
    } finally {
      await backend.close();
    }
  }, 600_000);

  it('indexes documents and ranks them by meaning', async () => {
    const docs = [
      { title: 'Wdrożenie na produkcję', body: 'Aplikację publikujemy poleceniem docker compose up -d na serwerze produkcyjnym, po akceptacji w workflow.' },
      { title: 'Urlopy', body: 'Wniosek urlopowy składasz w systemie kadrowym co najmniej tydzień wcześniej.' },
      { title: 'Database backups', body: 'Postgres is dumped every night with pg_dump and the files are kept for 30 days.' },
    ];
    for (const d of docs) {
      const res = await t.app.inject({ method: 'POST', url: '/api/knowledge/docs', headers: t.bearer(token), payload: { scope: { kind: 'org' }, type: 'note', tags: [], ...d } });
      expect(res.statusCode).toBe(201);
    }
    const deadline = Date.now() + 600_000;
    for (;;) {
      const s = (await t.app.inject({ method: 'GET', url: '/api/knowledge/semantic', headers: t.bearer(token) })).json().status as SemanticStatus;
      if (s.ready && s.indexed === s.total) break;
      if (s.phase === 'error') throw new Error(s.lastError ?? 'model error');
      if (Date.now() > deadline) throw new Error('indexing timed out');
      await new Promise((r) => setTimeout(r, 500));
    }
    const ask = async (q: string, mode: string) =>
      (await t.app.inject({ method: 'GET', url: `/api/knowledge/search?q=${encodeURIComponent(q)}&mode=${mode}`, headers: t.bearer(token) })).json() as {
        hits: KnowledgeSearchHit[];
        mode: string;
      };
    const deploy = await ask('jak opublikować nową wersję aplikacji', 'semantic');
    expect(deploy.mode).toBe('semantic');
    expect(deploy.hits[0]?.doc.title).toBe('Wdrożenie na produkcję');
    expect((await ask('urlop', 'semantic')).hits[0]?.doc.title).toBe('Urlopy');
    // cross-lingual: an English question finds the Polish doc (e5-small is weak here: top 2)
    expect((await ask('how do I request time off', 'semantic')).hits.slice(0, 2).map((h) => h.doc.title)).toContain('Urlopy');
    expect((await ask('deploying the application to the production server', 'semantic')).hits[0]?.doc.title).toBe('Wdrożenie na produkcję');
    // hybrid: keyword prefix match ("dump" → "dumped") fused with meaning
    const hybrid = await ask('postgres dump', 'hybrid');
    expect(hybrid.mode).toBe('hybrid');
    expect(hybrid.hits[0]?.doc.title).toBe('Database backups');
    expect(hybrid.hits[0]?.matchedBy).toContain('fulltext');
  }, 900_000);
});
