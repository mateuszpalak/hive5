import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KnowledgeDoc, KnowledgeSearchHit, KnowledgeService, MemoryItem } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { setEmbeddingBackendFactory } from './config.ts';
import { createFakeBackend, type FakeBackend } from './fake-embedder.ts';
import type { SemanticStatus } from './index.ts';

/**
 * Semantic + hybrid search end to end with a deterministic fake model: words in SYNONYMS share a
 * "meaning", so a query can find a document that has none of its words.
 */
const SYNONYMS = {
  samochód: 'car',
  samochody: 'car',
  auto: 'car',
  pojazd: 'car',
  pojazdy: 'car',
  vehicle: 'car',
  wdrożenie: 'deploy',
  wdrożyć: 'deploy',
  deployment: 'deploy',
  release: 'deploy',
};

let t: TestApp;
let backend: FakeBackend;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;

type SearchResponse = { hits: KnowledgeSearchHit[]; mode: string; fallback: string | null };

async function call<T = Record<string, unknown>>(app: TestApp, token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.app.inject({ method, url: `/api/knowledge${url}`, headers: app.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function status(app: TestApp, token: string): Promise<SemanticStatus> {
  return (await call<{ status: SemanticStatus }>(app, token, 'GET', '/semantic')).body.status;
}

/** wait until the background indexer has embedded everything */
async function indexed(app: TestApp, token: string): Promise<SemanticStatus> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const s = await status(app, token);
    if (s.ready && s.pending === 0 && s.indexed === s.total) return s;
    if (Date.now() > deadline) throw new Error(`index not ready: ${JSON.stringify(s)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function createDoc(token: string, input: { title: string; body: string; scope?: unknown; tags?: string[] }): Promise<KnowledgeDoc> {
  const res = await call<{ doc: KnowledgeDoc }>(t, token, 'POST', '/docs', { scope: input.scope ?? { kind: 'org' }, type: 'note', title: input.title, body: input.body, tags: input.tags ?? [] });
  expect(res.status).toBe(201);
  return res.body.doc;
}

const search = (q: string, extra = '') => call<SearchResponse>(t, ala.token, 'GET', `/search?q=${encodeURIComponent(q)}${extra}`);

beforeAll(async () => {
  setEmbeddingBackendFactory(() => (backend = createFakeBackend({ synonyms: SYNONYMS })));
  t = await createTestApp({ modules: ['knowledge'] });
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bob@example.com', 'Bob');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(ala.token) })).json().orgs[0].id;
});

afterAll(async () => {
  setEmbeddingBackendFactory(null);
  await t?.close();
});

describe('semantic index', () => {
  let fleet: KnowledgeDoc;
  let deploy: KnowledgeDoc;

  it('embeds new documents in the background', async () => {
    fleet = await createDoc(ala.token, { title: 'Flota firmy', body: 'Każdy samochód służbowy przechodzi przegląd raz w roku.', tags: ['flota'] });
    deploy = await createDoc(ala.token, { title: 'Proces wydawniczy', body: 'Wdrożenie na produkcję robimy przez docker compose po akceptacji.\n\nRelease notes trafiają do kanału #general.' });
    await createDoc(ala.token, { title: 'Przepis na sernik', body: 'Twaróg, jajka, cukier. Piec godzinę.' });
    const s = await indexed(t, ala.token);
    expect(s).toMatchObject({ available: true, enabled: true, phase: 'ready', total: 3, indexed: 3, pending: 0, model: 'fake/bag-of-words', dimensions: 384, lastError: null });
    expect(s.chunks).toBeGreaterThanOrEqual(3);
    // passages were embedded with the e5 prefix and the document context
    expect(backend.calls.flat().some((c) => c.startsWith('passage: Flota firmy #flota Każdy samochód'))).toBe(true);
  });

  it('finds documents by meaning when no word matches (hybrid is the default)', async () => {
    const res = await search('pojazdy');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('hybrid');
    expect(res.body.fallback).toBeNull();
    expect(res.body.hits.map((h) => h.doc.id)).toEqual([fleet.id]);
    expect(res.body.hits[0]).toMatchObject({ matchedBy: ['semantic'] });
    expect(res.body.hits[0]!.snippet).toContain('samochód');
    expect(res.body.hits[0]!.score).toBeGreaterThan(0);

    const ft = await search('pojazdy', '&mode=fulltext');
    expect(ft.body.mode).toBe('fulltext');
    expect(ft.body.hits).toEqual([]);
  });

  it('fuses keyword and semantic matches (RRF)', async () => {
    const res = await search('wdrożenie');
    const top = res.body.hits[0]!;
    expect(top.doc.id).toBe(deploy.id);
    expect(top.matchedBy).toEqual(['fulltext', 'semantic']);
    expect(top.snippet).toContain('**'); // full-text highlight wins over the chunk excerpt
    expect(top.score).toBeCloseTo(1);
    // semantic-only mode returns similarities
    const sem = await search('release', '&mode=semantic');
    expect(sem.body.mode).toBe('semantic');
    expect(sem.body.hits[0]!.doc.id).toBe(deploy.id);
    expect(sem.body.hits[0]!.matchedBy).toEqual(['semantic']);
    expect(sem.body.hits.some((h) => h.doc.title === 'Przepis na sernik')).toBe(false);
  });

  it('applies minScore to semantic hits', async () => {
    const res = await search('pojazd', '&mode=semantic&minScore=0.99');
    expect(res.body.hits).toEqual([]);
  });

  it('re-embeds a document after an edit', async () => {
    const res = await call<{ doc: KnowledgeDoc }>(t, ala.token, 'PATCH', `/docs/${fleet.id}`, { body: 'Rowery firmowe stoją w piwnicy.', expectedVersion: fleet.version });
    expect(res.status).toBe(200);
    const s = await indexed(t, ala.token);
    expect(s.indexed).toBe(3);
    expect((await search('pojazdy')).body.hits).toEqual([]);
    expect((await search('rowery', '&mode=semantic')).body.hits.map((h) => h.doc.id)).toEqual([fleet.id]);
  });

  it('respects access control (private docs of others never surface)', async () => {
    const secret = await createDoc(bob.token, { title: 'Moje auto', body: 'Prywatna notatka o samochodzie.', scope: { kind: 'user' } });
    await indexed(t, bob.token);
    const asAla = await search('vehicle', '&mode=semantic');
    expect(asAla.body.hits.some((h) => h.doc.id === secret.id)).toBe(false);
    const asBob = await call<SearchResponse>(t, bob.token, 'GET', '/search?q=vehicle&mode=semantic');
    expect(asBob.body.hits.map((h) => h.doc.id)).toContain(secret.id);
    // filters (scopes/types) apply to the vector retriever too
    const orgOnly = await call<SearchResponse>(t, bob.token, 'GET', '/search?q=vehicle&mode=semantic&scopes=org');
    expect(orgOnly.body.hits.some((h) => h.doc.id === secret.id)).toBe(false);
  });

  it('drops chunks of deleted documents', async () => {
    const doc = await createDoc(ala.token, { title: 'Do usunięcia', body: 'auto auto auto' });
    await indexed(t, ala.token);
    expect((await call(t, ala.token, 'DELETE', `/docs/${doc.id}`)).status).toBe(200);
    const [row] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM knowledge_chunks WHERE doc_id = ${doc.id}`;
    expect(row!.n).toBe(0);
  });

  it('is used by the service (agents: search_knowledge)', async () => {
    const k = t.services.get('knowledge') as KnowledgeService;
    const hits = await k.search({ orgId, query: 'deployment', viewer: { kind: 'agent', id: crypto.randomUUID() } });
    expect(hits[0]!.doc.id).toBe(deploy.id);
    expect(hits[0]!.matchedBy).toContain('semantic');
  });
});

describe('memories (recall)', () => {
  let car: MemoryItem;

  it('recalls by meaning', async () => {
    car = (await call<{ memory: MemoryItem }>(t, ala.token, 'POST', '/memories', { content: 'Na spotkania biorę samochód', tags: [] })).body.memory;
    await call(t, ala.token, 'POST', '/memories', { content: 'Lubię herbatę bez cukru', tags: [] });
    await call(t, bob.token, 'POST', '/memories', { content: 'Mam nowe auto', tags: [] });
    await indexed(t, ala.token);
    const res = await call<{ memories: MemoryItem[]; mode: string }>(t, ala.token, 'GET', '/memories?q=pojazd');
    expect(res.body.mode).toBe('hybrid');
    expect(res.body.memories.map((m) => m.id)).toEqual([car.id]);
    const k = t.services.get('knowledge') as KnowledgeService;
    const recalled = await k.recall({ orgId, owner: { kind: 'user', id: ala.id }, query: 'vehicle' });
    expect(recalled.map((m) => m.id)).toEqual([car.id]);
  });

  it('re-embeds an edited memory', async () => {
    await call(t, ala.token, 'PATCH', `/memories/${car.id}`, { content: 'Na spotkania biorę rower' });
    await indexed(t, ala.token);
    const res = await call<{ memories: MemoryItem[] }>(t, ala.token, 'GET', '/memories?q=pojazd');
    expect(res.body.memories).toEqual([]);
  });
});

describe('settings', () => {
  it('only admins change settings', async () => {
    const res = await call(t, bob.token, 'PUT', '/semantic/settings', { semanticEnabled: false });
    expect(res.status).toBe(403);
    expect((await call<{ canManage: boolean }>(t, bob.token, 'GET', '/semantic')).body.canManage).toBe(false);
    expect((await call<{ canManage: boolean }>(t, ala.token, 'GET', '/semantic')).body.canManage).toBe(true);
  });

  it('switching off falls back to full-text everywhere', async () => {
    const off = await call<{ status: SemanticStatus }>(t, ala.token, 'PUT', '/semantic/settings', { semanticEnabled: false });
    expect(off.status).toBe(200);
    expect(off.body.status).toMatchObject({ enabled: false, pending: 0 });
    const def = await search('pojazdy');
    expect(def.body.mode).toBe('fulltext');
    const asked = await search('pojazdy', '&mode=semantic');
    expect(asked.body).toMatchObject({ mode: 'fulltext', fallback: 'org-disabled', hits: [] });
    // new content is not embedded while off
    const before = backend.calls.length;
    await createDoc(ala.token, { title: 'Nowy pojazd', body: 'test' });
    await new Promise((r) => setTimeout(r, 100));
    expect(backend.calls.length).toBe(before);
    expect((await status(t, ala.token)).indexed).toBeLessThan((await status(t, ala.token)).total);
  });

  it('switching on again catches up, reindex rebuilds everything', async () => {
    await call(t, ala.token, 'PUT', '/semantic/settings', { semanticEnabled: true });
    const s = await indexed(t, ala.token);
    expect(s.enabled).toBe(true);
    const calls = backend.calls.length;
    const res = await call<{ status: SemanticStatus }>(t, ala.token, 'POST', '/semantic/reindex');
    expect(res.status).toBe(200);
    const after = await indexed(t, ala.token);
    expect(after.indexed).toBe(after.total);
    expect(backend.calls.length).toBeGreaterThan(calls);
    expect((await call(t, bob.token, 'POST', '/semantic/reindex')).status).toBe(403);
  });
});

describe('graceful fallback', () => {
  let broken: TestApp;
  let token: string;

  beforeAll(async () => {
    setEmbeddingBackendFactory(() => createFakeBackend({ failLoad: 'Nie udało się pobrać modelu' }));
    broken = await createTestApp({ modules: ['knowledge'] });
    token = (await broken.login('ala@example.com', 'Ala')).token;
  });
  afterAll(() => broken?.close());

  it('searches full-text when the model cannot be loaded', async () => {
    await call(broken, token, 'POST', '/docs', { scope: { kind: 'org' }, type: 'note', title: 'Kolejka', body: 'Postgres SKIP LOCKED', tags: [] });
    const res = await call<SearchResponse>(broken, token, 'GET', '/search?q=postgres');
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('fulltext');
    expect(res.body.fallback).toBe('not-ready');
    expect(res.body.hits).toHaveLength(1);
    const s = await status(broken, token);
    expect(s).toMatchObject({ available: true, ready: false, phase: 'error', lastError: 'Nie udało się pobrać modelu', indexed: 0 });
  });

  it('reports a server without embeddings', async () => {
    setEmbeddingBackendFactory(null);
    // The server admin's switch, set explicitly: the ambient environment must not decide this test
    // (CI runs the whole suite with HIVE_EMBEDDINGS=fake, which turns the fake model on).
    vi.stubEnv('HIVE_EMBEDDINGS', 'off');
    const off = await createTestApp({ modules: ['knowledge'] });
    try {
      const tok = (await off.login('ala@example.com', 'Ala')).token;
      const s = await status(off, tok);
      expect(s).toMatchObject({ available: false, phase: 'disabled', enabled: true });
      expect(s.unavailableReason).not.toBe('');
      const res = await call<SearchResponse>(off, tok, 'GET', '/search?q=cokolwiek&mode=hybrid');
      expect(res.body).toMatchObject({ mode: 'fulltext', fallback: 'server-disabled' });
      expect((await call(off, tok, 'POST', '/semantic/reindex')).status).toBe(400);
    } finally {
      await off.close();
      vi.unstubAllEnvs();
    }
  });
});
