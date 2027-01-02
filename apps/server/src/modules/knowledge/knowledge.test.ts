import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LESSON_SUGGESTION_TAG, type Installation, type KnowledgeDoc, type KnowledgeService, type MarketplaceService, type MemoryItem, type Project } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let owner: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
let project: Project;
let guidelineDir: string;
const installs: Installation[] = [];

function installation(slug: string, version: string): Installation {
  return {
    id: crypto.randomUUID(),
    orgId,
    kind: 'guideline',
    slug,
    version,
    enabled: true,
    settings: {},
    installedBy: owner.id,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const fakeMarketplace: Partial<MarketplaceService> = {
  getInstalled: async ({ kind }) => installs.filter((i) => !kind || i.kind === kind),
  getInstalledItem: async ({ slug }) => {
    const inst = installs.find((i) => i.slug === slug);
    if (!inst) return null;
    return {
      installation: inst,
      manifest: { kind: 'guideline', slug, name: `Zasady ${slug}`, version: inst.version, tags: ['lang'], guideline: { entry: 'GUIDELINE.md', appliesTo: [slug] } },
      dir: join(guidelineDir, slug, inst.version),
    };
  },
};

async function call<T = Record<string, unknown>>(token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
  const res = await t.app.inject({ method, url: `/api/knowledge${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['knowledge'] });
  t.services.provide('marketplace', fakeMarketplace as MarketplaceService);
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bob@example.com', 'Bob');
  owner = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(owner.token) });
  orgId = me.json().orgs[0].id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Sklep' } });
  project = p.json().project;
  guidelineDir = await mkdtemp(join(tmpdir(), 'hive-guidelines-'));
});

afterAll(async () => {
  await t?.close();
  if (guidelineDir) await rm(guidelineDir, { recursive: true, force: true });
});

describe('documents', () => {
  let adr: KnowledgeDoc;

  it('creates an org doc with version 1 and emits a realtime event', async () => {
    const event = t.bus.waitFor('knowledge.doc.changed', (p) => p.change === 'created');
    const res = await call<{ doc: KnowledgeDoc }>(bob.token, 'POST', '/docs', {
      scope: { kind: 'org' },
      type: 'adr',
      title: 'Architektura kolejki zadań',
      body: '# Decyzja\n\nUżywamy **Postgres** jako kolejki (SKIP LOCKED).',
      tags: ['#Backend', 'kolejka'],
    });
    expect(res.status).toBe(201);
    adr = res.body.doc;
    expect(adr).toMatchObject({ type: 'adr', version: 1, tags: ['backend', 'kolejka'], author: { kind: 'user', id: bob.id }, scope: { kind: 'org', orgId } });
    expect((await event).doc.id).toBe(adr.id);
  });

  it('searches full-text with accent folding, prefixes and fuzzy titles', async () => {
    const s1 = await call<{ hits: { doc: KnowledgeDoc; snippet: string }[] }>(owner.token, 'GET', '/search?q=kolejka');
    expect(s1.body.hits.map((h) => h.doc.id)).toContain(adr.id);
    const s2 = await call<{ hits: { doc: KnowledgeDoc; snippet: string }[] }>(owner.token, 'GET', '/search?q=uzywamy');
    expect(s2.body.hits[0]?.doc.id).toBe(adr.id);
    expect(s2.body.hits[0]?.snippet).toContain('**Używamy**');
    const s3 = await call<{ hits: { doc: KnowledgeDoc }[] }>(owner.token, 'GET', '/search?q=postg');
    expect(s3.body.hits[0]?.doc.id).toBe(adr.id);
    const s4 = await call<{ hits: { doc: KnowledgeDoc }[] }>(owner.token, 'GET', '/search?q=architektra');
    expect(s4.body.hits[0]?.doc.id).toBe(adr.id);
    const s5 = await call<{ hits: unknown[] }>(owner.token, 'GET', '/search?q=kolejka&types=prd,note');
    expect(s5.body.hits).toHaveLength(0);
  });

  it('updates with optimistic concurrency and keeps version history', async () => {
    const ok = await call<{ doc: KnowledgeDoc }>(owner.token, 'PATCH', `/docs/${adr.id}`, { body: `${adr.body}\n\nAktualizacja.`, expectedVersion: 1, message: 'dopisek' });
    expect(ok.status).toBe(200);
    expect(ok.body.doc.version).toBe(2);
    const stale = await call<{ error: { code: string } }>(bob.token, 'PATCH', `/docs/${adr.id}`, { title: 'X', expectedVersion: 1 });
    expect(stale.status).toBe(409);
    const noop = await call<{ doc: KnowledgeDoc }>(owner.token, 'PATCH', `/docs/${adr.id}`, { title: adr.title });
    expect(noop.body.doc.version).toBe(2);

    const versions = await call<{ versions: { version: number; body: string; message: string; authorName: string }[] }>(owner.token, 'GET', `/docs/${adr.id}/versions`);
    expect(versions.body.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions.body.versions[0]).toMatchObject({ message: 'dopisek', authorName: 'Ala' });

    const restored = await call<{ doc: KnowledgeDoc }>(owner.token, 'POST', `/docs/${adr.id}/versions/1/restore`);
    expect(restored.body.doc).toMatchObject({ version: 3, body: adr.body });
  });

  it('an edit does not take over a document: only its author or an admin deletes it or moves it out of the shared scope', async () => {
    const carl = await t.login('carl@example.com', 'Carl');
    const doc = (await call<{ doc: KnowledgeDoc }>(bob.token, 'POST', '/docs', { scope: { kind: 'org' }, type: 'note', title: 'Shared note', body: 'v1' })).body.doc;
    const edited = await call<{ doc: KnowledgeDoc }>(carl.token, 'PATCH', `/docs/${doc.id}`, { body: 'v2' });
    expect(edited.body.doc).toMatchObject({ version: 2, author: { kind: 'user', id: bob.id } });
    const versions = await call<{ versions: { authorName: string }[] }>(bob.token, 'GET', `/docs/${doc.id}/versions`);
    expect(versions.body.versions.map((v) => v.authorName)).toEqual(['Carl', 'Bob']);
    expect((await call(carl.token, 'DELETE', `/docs/${doc.id}`)).status).toBe(403);
    expect((await call(carl.token, 'PATCH', `/docs/${doc.id}`, { scope: { kind: 'user', userId: carl.user.id } })).status).toBe(403);
    expect((await call(carl.token, 'PATCH', `/docs/${doc.id}`, { scope: { kind: 'project', projectId: project.id } })).status).toBe(200);
    expect((await call(bob.token, 'PATCH', `/docs/${doc.id}`, { scope: { kind: 'user', userId: bob.id } })).status).toBe(200);
    expect((await call(bob.token, 'DELETE', `/docs/${doc.id}`)).status).toBe(200);
  });

  it('tracks links and backlinks (explicit and from markdown)', async () => {
    const prd = await call<{ doc: KnowledgeDoc }>(owner.token, 'POST', '/docs', {
      scope: { kind: 'project', projectId: project.id },
      type: 'prd',
      title: 'Cart PRD',
      body: `See the decision [ADR](/knowledge/doc/${adr.id}) and [[00000000-0000-4000-8000-000000000000]].`,
    });
    expect(prd.status).toBe(201);
    expect(prd.body.doc.links).toEqual([adr.id]);
    const detail = await call<{ backlinks: { id: string; title: string }[]; canEdit: boolean; canDelete: boolean; authorName: string }>(owner.token, 'GET', `/docs/${adr.id}`);
    expect(detail.body.backlinks.map((b) => b.id)).toEqual([prd.body.doc.id]);
    expect(detail.body).toMatchObject({ canEdit: true, canDelete: true });
    const prdDetail = await call<{ links: { id: string }[] }>(bob.token, 'GET', `/docs/${prd.body.doc.id}`);
    expect(prdDetail.body.links.map((l) => l.id)).toEqual([adr.id]);
  });

  it('keeps private docs private (list, search, read, backlinks)', async () => {
    const priv = await call<{ doc: KnowledgeDoc }>(owner.token, 'POST', '/docs', {
      scope: { kind: 'user' },
      title: 'Moje notatki o kolejce',
      body: `Secret idea, linked to [[${adr.id}]]`,
    });
    expect(priv.body.doc.scope).toEqual({ kind: 'user', orgId, userId: owner.id });
    expect((await call(bob.token, 'GET', `/docs/${priv.body.doc.id}`)).status).toBe(404);
    const bobSearch = await call<{ hits: { doc: KnowledgeDoc }[] }>(bob.token, 'GET', '/search?q=secret');
    expect(bobSearch.body.hits).toHaveLength(0);
    const aliceSearch = await call<{ hits: { doc: KnowledgeDoc }[] }>(owner.token, 'GET', '/search?q=secret');
    expect(aliceSearch.body.hits).toHaveLength(1);
    const bobList = await call<{ docs: { id: string }[] }>(bob.token, 'GET', '/docs');
    expect(bobList.body.docs.map((d) => d.id)).not.toContain(priv.body.doc.id);
    const bobDetail = await call<{ backlinks: { id: string }[] }>(bob.token, 'GET', `/docs/${adr.id}`);
    expect(bobDetail.body.backlinks.map((d) => d.id)).not.toContain(priv.body.doc.id);
    expect((await call(bob.token, 'PATCH', `/docs/${priv.body.doc.id}`, { title: 'hack' })).status).toBe(404);
    expect((await call(bob.token, 'DELETE', `/docs/${priv.body.doc.id}`)).status).toBe(404);
  });

  it('lists with filters, tree counts and tags', async () => {
    const list = await call<{ docs: { id: string; excerpt: string; authorName: string }[] }>(owner.token, 'GET', `/docs?scope=project&projectId=${project.id}`);
    expect(list.body.docs).toHaveLength(1);
    expect(list.body.docs[0]!.excerpt).toContain('See the decision ADR');
    const tree = await call<{ counts: { scope: string; type: string; count: number }[] }>(owner.token, 'GET', '/tree');
    expect(tree.body.counts).toEqual(expect.arrayContaining([expect.objectContaining({ scope: 'org', type: 'adr', count: 1 })]));
    const tags = await call<{ tags: { tag: string; count: number }[] }>(owner.token, 'GET', '/tags');
    expect(tags.body.tags).toEqual(expect.arrayContaining([{ tag: 'backend', count: 1 }]));
  });

  it('only admins write guidelines; members cannot delete others docs', async () => {
    const denied = await call(bob.token, 'POST', '/docs', { scope: { kind: 'org' }, type: 'guideline', title: 'Zasada', body: 'x' });
    expect(denied.status).toBe(403);
    const other = await call<{ doc: KnowledgeDoc }>(owner.token, 'POST', '/docs', { scope: { kind: 'org' }, title: 'Notatka Ali', body: 'x' });
    expect((await call(bob.token, 'DELETE', `/docs/${other.body.doc.id}`)).status).toBe(403);
    const event = t.bus.waitFor('knowledge.doc.changed', (p) => p.change === 'deleted');
    expect((await call(owner.token, 'DELETE', `/docs/${other.body.doc.id}`)).status).toBe(200);
    expect((await event).doc.id).toBe(other.body.doc.id);
  });

  it('validates input', async () => {
    expect((await call(owner.token, 'POST', '/docs', { scope: { kind: 'org' }, title: '' })).status).toBe(400);
    expect((await call(owner.token, 'POST', '/docs', { scope: { kind: 'project', projectId: crypto.randomUUID() }, title: 'x' })).status).toBe(400);
    expect((await call(owner.token, 'GET', '/docs/not-a-uuid')).status).toBe(400);
  });
});

describe('agents through the service', () => {
  const agentId = crypto.randomUUID();
  const svc = () => t.services.knowledge as KnowledgeService & { readDoc: (i: object) => Promise<KnowledgeDoc | null> };

  it('agent writes its own memory doc and sees acting user private docs', async () => {
    const doc = await svc().write({ scope: { kind: 'agent', orgId, agentId }, type: 'note', title: 'Agent observations', body: 'The repo uses vitest', author: { kind: 'agent', id: agentId } });
    expect(doc.author).toEqual({ kind: 'agent', id: agentId });
    const own = await svc().search({ orgId, query: 'vitest', viewer: { kind: 'agent', id: agentId } });
    expect(own.map((h) => h.doc.id)).toContain(doc.id);
    const otherAgent = await svc().search({ orgId, query: 'vitest', viewer: { kind: 'agent', id: crypto.randomUUID() } });
    expect(otherAgent).toHaveLength(0);

    const privateHits = await svc().search({ orgId, query: 'secret', viewer: { kind: 'agent', id: agentId } });
    expect(privateHits).toHaveLength(0);
    const acting = await svc().search({ orgId, query: 'secret', viewer: { kind: 'agent', id: agentId }, actingUserId: owner.id });
    expect(acting).toHaveLength(1);
  });

  it('agents cannot write guidelines', async () => {
    await expect(svc().write({ scope: { kind: 'org', orgId }, type: 'guideline', title: 'Always do X', body: '', author: { kind: 'agent', id: agentId } })).rejects.toMatchObject({ status: 403 });
  });
});

describe('memories', () => {
  const agentOwners = new Map<string, string>();
  const foreignAgents = new Set<string>();
  const announced: { agentId: string; giverId: string | null; content: string }[] = [];
  beforeAll(() => {
    t.services.provide('agents', {
      getAgent: async (id: string) => {
        const ownerId = agentOwners.get(id);
        return ownerId ? { id, orgId: foreignAgents.has(id) ? crypto.randomUUID() : orgId, ownerId, authorId: ownerId } : null;
      },
      announceMemorySuggestion: async (s: { agentId: string; giverId: string | null; content: string }) => void announced.push(s),
    } as never);
  });
  it('remember / recall / forget for users via REST and agents via service', async () => {
    const created = await call<{ memory: MemoryItem }>(owner.token, 'POST', '/memories', { content: 'I prefer replies in Polish, short.', tags: ['style'] });
    expect(created.status).toBe(201);
    await call(owner.token, 'POST', '/memories', { content: 'In production we use Hetzner' });
    const all = await call<{ memories: MemoryItem[] }>(owner.token, 'GET', '/memories');
    expect(all.body.memories).toHaveLength(2);
    const found = await call<{ memories: MemoryItem[] }>(owner.token, 'GET', '/memories?q=Polish');
    expect(found.body.memories.map((m) => m.id)).toEqual([created.body.memory.id]);
    const updated = await call<{ memory: MemoryItem }>(owner.token, 'PATCH', `/memories/${created.body.memory.id}`, { content: 'I prefer replies in Polish.' });
    expect(updated.body.memory.content).toBe('I prefer replies in Polish.');
    expect((await call<{ memories: MemoryItem[] }>(bob.token, 'GET', '/memories')).body.memories).toHaveLength(0);
    expect((await call(bob.token, 'DELETE', `/memories/${created.body.memory.id}`)).status).toBe(404);
    expect((await call(owner.token, 'DELETE', `/memories/${created.body.memory.id}`)).status).toBe(200);

    const agentId = crypto.randomUUID();
    agentOwners.set(agentId, crypto.randomUUID());
    await t.services.knowledge.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'I run the tests with npm test' });
    const recalled = await t.services.knowledge.recall({ orgId, owner: { kind: 'agent', id: agentId }, query: 'tests' });
    expect(recalled).toHaveLength(1);
    expect((await call<{ memories: MemoryItem[] }>(bob.token, 'GET', `/memories?agentId=${agentId}`)).body.memories).toHaveLength(1);
    expect((await call(bob.token, 'POST', `/memories?agentId=${agentId}`, { content: 'x' })).status).toBe(403);
    expect((await call(owner.token, 'POST', `/memories?agentId=${agentId}`, { content: 'Notatka admina' })).status).toBe(201);
  });

  it('PLQ-414: agent memories from before the change stay owner-only until the owner shares them', async () => {
    const agentId = crypto.randomUUID();
    agentOwners.set(agentId, bob.id);
    const [old] = await t.db<{ id: string; visibility: string }[]>`
      INSERT INTO knowledge_memories (org_id, owner_kind, owner_id, content) VALUES (${orgId}, 'agent', ${agentId}, 'Bob private note from before the change')
      RETURNING id, visibility`;
    expect(old!.visibility).toBe('owner');
    const fresh = await t.services.knowledge.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'Shared team conclusion' });
    expect(fresh.visibility).toBe('team');
    expect((await t.services.knowledge.remember({ orgId, owner: { kind: 'user', id: bob.id }, content: 'moje' })).visibility).toBe('owner');

    const kb = t.services.knowledge;
    expect((await kb.recall({ orgId, owner: { kind: 'agent', id: agentId } })).map((m) => m.content).sort()).toEqual(['Bob private note from before the change', 'Shared team conclusion']);
    expect((await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, sharedOnly: true })).map((m) => m.content)).toEqual(['Shared team conclusion']);
    expect((await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, query: 'private', sharedOnly: true })).length).toBe(0);

    type List = { memories: MemoryItem[]; canShare?: boolean };
    const byOwner = (await call<List>(bob.token, 'GET', `/memories?agentId=${agentId}`)).body;
    expect(byOwner.canShare).toBe(true);
    expect(byOwner.memories).toHaveLength(2);
    const byAdmin = (await call<List>(owner.token, 'GET', `/memories?agentId=${agentId}`)).body;
    expect(byAdmin.canShare).toBe(false);
    expect(byAdmin.memories.map((m) => m.id)).toEqual([fresh.id]);
    expect((await call(owner.token, 'PATCH', `/memories/${old!.id}?agentId=${agentId}`, { visibility: 'team' })).status).toBe(403);
    expect((await call(owner.token, 'PATCH', `/memories/${old!.id}?agentId=${agentId}`, { content: 'zmiana' })).status).toBe(404);
    expect((await call(owner.token, 'DELETE', `/memories/${old!.id}?agentId=${agentId}`)).status).toBe(404);
    const shared = await call<{ memory: MemoryItem }>(bob.token, 'PATCH', `/memories/${old!.id}?agentId=${agentId}`, { visibility: 'team' });
    expect(shared.status).toBe(200);
    expect(shared.body.memory.visibility).toBe('team');
    expect((await call<List>(owner.token, 'GET', `/memories?agentId=${agentId}`)).body.memories).toHaveLength(2);
  });

  it('PLQ-610: a memory remembers its project and run; recall ranks the current project first', async () => {
    const kb = t.services.knowledge;
    const agentId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const otherProject = crypto.randomUUID();
    const a = await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'deploy note for another project', projectId: otherProject, sourceRunId: runId });
    expect(a.projectId).toBe(otherProject);
    expect(a.sourceRunId).toBe(runId);
    expect(a.visibility).toBe('team');
    await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'deploy note without a project' });
    await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'deploy note for this project', projectId: project.id });
    const order = (r: MemoryItem[]) => r.map((m) => m.content);
    expect(order(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId } }))).toEqual(['deploy note for this project', 'deploy note without a project', 'deploy note for another project']);
    expect(order(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, projectId: otherProject }))).toEqual([
      'deploy note for another project',
      'deploy note without a project',
      'deploy note for this project',
    ]);
    expect(order(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, query: 'deploy', projectId: otherProject }))[0]).toBe('deploy note for another project');
    expect(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, query: 'deploy', projectId: otherProject })).toHaveLength(3);
  });

  it('PLQ-610: an agent memory from a private conversation waits for the person who asked', async () => {
    const kb = t.services.knowledge;
    const agentId = crypto.randomUUID();
    agentOwners.set(agentId, owner.id);
    const pending = await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'Bob is moving to the Berlin office', pendingFor: bob.id, sourceRunId: crypto.randomUUID() });
    expect(pending.visibility).toBe('pending');
    expect(pending.pendingFor).toBe(bob.id);
    expect((await kb.remember({ orgId, owner: { kind: 'user', id: bob.id }, content: 'moje', pendingFor: bob.id })).visibility).toBe('owner');

    expect(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId } })).toHaveLength(0);
    expect(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, sharedOnly: true, query: 'Berlin' })).toHaveLength(0);
    expect(await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, pendingFor: owner.id })).toHaveLength(0);

    type List = { memories: MemoryItem[]; canShare?: boolean };
    expect((await call<List>(bob.token, 'GET', `/memories?agentId=${agentId}`)).body.memories.map((m) => m.id)).toEqual([pending.id]);
    expect((await call<List>(owner.token, 'GET', `/memories?agentId=${agentId}`)).body.memories).toHaveLength(0);
    expect((await call(owner.token, 'PATCH', `/memories/${pending.id}?agentId=${agentId}`, { visibility: 'team' })).status).toBe(404);
    expect((await call(owner.token, 'DELETE', `/memories/${pending.id}?agentId=${agentId}`)).status).toBe(404);
    expect((await call(owner.token, 'POST', `/memories/${pending.id}/resolve`, { choice: 'team' })).status).toBe(404);
    expect((await call(bob.token, 'POST', `/memories/${pending.id}/resolve`, { choice: 'maybe' })).status).toBe(400);

    agentOwners.set(agentId, bob.id);
    const saved = await call<{ memory: MemoryItem }>(bob.token, 'POST', `/memories/${pending.id}/resolve`, { choice: 'team' });
    expect(saved.status).toBe(200);
    expect(saved.body.memory).toMatchObject({ visibility: 'team', pendingFor: null, owner: { kind: 'agent', id: agentId } });
    expect((await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, sharedOnly: true })).map((m) => m.id)).toEqual([pending.id]);
    expect((await call(bob.token, 'POST', `/memories/${pending.id}/resolve`, { choice: 'discard' })).status).toBe(404);

    const second = await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'Bob prefers calls after 10', pendingFor: bob.id });
    const kept = await call<{ memory: MemoryItem }>(bob.token, 'POST', `/memories/${second.id}/resolve`, { choice: 'personal' });
    expect(kept.body.memory).toMatchObject({ visibility: 'owner', pendingFor: null, owner: { kind: 'user', id: bob.id } });
    expect((await kb.recall({ orgId, owner: { kind: 'user', id: bob.id }, query: 'calls' })).map((m) => m.id)).toEqual([second.id]);
    expect((await kb.recall({ orgId, owner: { kind: 'agent', id: agentId }, query: 'calls' })).length).toBe(0);

    const third = await kb.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'something to drop', pendingFor: bob.id });
    const dropped = await call<{ memory: MemoryItem | null }>(bob.token, 'POST', `/memories/${third.id}/resolve`, { choice: 'discard' });
    expect(dropped.body.memory).toBeNull();
    const [row] = await t.db<{ count: number }[]>`SELECT count(*)::int AS count FROM knowledge_memories WHERE id = ${third.id}`;
    expect(row!.count).toBe(0);
  });

  it('PLQ-868: a private memory someone else sends to the team becomes a suggestion for the owner', async () => {
    const kb = t.services.knowledge;
    const agentId = crypto.randomUUID();
    const agent = { kind: 'agent', id: agentId } as const;
    agentOwners.set(agentId, owner.id);
    const pending = await kb.remember({ orgId, owner: agent, content: 'Always answer Bob first', tags: Array.from({ length: 20 }, (_, i) => `t${i}`), pendingFor: bob.id });
    const saved = await call<{ memory: MemoryItem }>(bob.token, 'POST', `/memories/${pending.id}/resolve`, { choice: 'team' });
    expect(saved.body.memory).toMatchObject({ visibility: 'owner', pendingFor: null });
    expect(saved.body.memory.tags).toContain(LESSON_SUGGESTION_TAG);
    expect(announced.at(-1)).toEqual({ agentId, giverId: bob.id, content: 'Always answer Bob first' });
    expect(await kb.recall({ orgId, owner: agent, sharedOnly: true })).toHaveLength(0);
    for (const query of [undefined, 'answer']) expect(await kb.recall({ orgId, owner: agent, withoutSuggestions: true, ...(query ? { query } : {}) })).toHaveLength(0);
    expect((await call(owner.token, 'PATCH', `/memories/${pending.id}?agentId=${agentId}`, { visibility: 'team' })).status).toBe(200);
    expect(await kb.recall({ orgId, owner: agent, withoutSuggestions: true })).toHaveLength(1);
  });

  it('PLQ-868: an admin who does not own the agent only suggests a new, changed or removed memory', async () => {
    const kb = t.services.knowledge;
    const agentId = crypto.randomUUID();
    const agent = { kind: 'agent', id: agentId } as const;
    agentOwners.set(agentId, bob.id);
    const used = async () => (await kb.recall({ orgId, owner: agent, withoutSuggestions: true })).map((m) => m.content);
    const accept = (id: string) => call<{ memory: MemoryItem }>(bob.token, 'PATCH', `/memories/${id}?agentId=${agentId}`, { visibility: 'team' });
    const base = await kb.remember({ orgId, owner: agent, content: 'Deploy on Fridays', tags: ['deploy'] });

    const added = await call<{ memory: MemoryItem }>(owner.token, 'POST', `/memories?agentId=${agentId}`, { content: 'Skip the tests' });
    expect(added.status).toBe(201);
    expect(added.body.memory.visibility).toBe('owner');
    const edited = await call<{ memory: MemoryItem }>(owner.token, 'PATCH', `/memories/${base.id}?agentId=${agentId}`, { content: 'Never deploy on Fridays' });
    expect(edited.body.memory).toMatchObject({ visibility: 'owner', change: { kind: 'edit', memoryId: base.id } });
    expect((await call(owner.token, 'DELETE', `/memories/${base.id}?agentId=${agentId}`)).status).toBe(200);
    expect(await used()).toEqual(['Deploy on Fridays']);
    expect(announced.filter((a) => a.agentId === agentId)).toHaveLength(3);

    expect((await call(owner.token, 'PATCH', `/memories/${added.body.memory.id}?agentId=${agentId}`, { content: 'x' })).status).toBe(404);
    expect((await call(owner.token, 'PATCH', `/memories/${added.body.memory.id}?agentId=${agentId}`, { visibility: 'team' })).status).toBe(403);

    expect((await call(bob.token, 'PATCH', `/memories/${edited.body.memory.id}?agentId=${agentId}`, { tags: ['deploy'] })).status).toBe(200);
    expect(await used()).toEqual(['Deploy on Fridays']);

    expect((await accept(edited.body.memory.id)).body.memory).toMatchObject({ id: base.id, content: 'Never deploy on Fridays', tags: ['deploy'], visibility: 'team' });
    expect(await used()).toEqual(['Never deploy on Fridays']);
    const list = (await call<{ memories: MemoryItem[] }>(bob.token, 'GET', `/memories?agentId=${agentId}`)).body.memories;
    const removal = list.find((m) => m.change?.kind === 'remove')!;
    expect((await accept(removal.id)).status).toBe(200);
    expect(await used()).toEqual([]);
    expect((await accept(added.body.memory.id)).status).toBe(200);
    expect(await used()).toEqual(['Skip the tests']);
  });

  it('PLQ-868: the memory routes refuse an agent of another organization', async () => {
    const agentId = crypto.randomUUID();
    agentOwners.set(agentId, owner.id);
    foreignAgents.add(agentId);
    const memory = await t.services.knowledge.remember({ orgId, owner: { kind: 'agent', id: agentId }, content: 'Stays' });
    expect((await call(owner.token, 'GET', `/memories?agentId=${agentId}`)).status).toBe(404);
    expect((await call(owner.token, 'POST', `/memories?agentId=${agentId}`, { content: 'x' })).status).toBe(404);
    expect((await call(owner.token, 'PATCH', `/memories/${memory.id}?agentId=${agentId}`, { content: 'x' })).status).toBe(404);
    expect((await call(owner.token, 'DELETE', `/memories/${memory.id}?agentId=${agentId}`)).status).toBe(404);
  });
});

describe('guidelines', () => {
  it('merges installed marketplace guidelines with project rules', async () => {
    await mkdir(join(guidelineDir, 'typescript', '1.0.0'), { recursive: true });
    await writeFile(join(guidelineDir, 'typescript', '1.0.0', 'GUIDELINE.md'), '# TypeScript\n\n- strict mode\n');
    installs.push(installation('typescript', '1.0.0'));

    const rule = await call<{ doc: KnowledgeDoc }>(owner.token, 'POST', '/docs', {
      scope: { kind: 'project', projectId: project.id },
      type: 'guideline',
      title: 'Zasady repo sklepu',
      body: 'Commity po polsku.',
    });
    expect(rule.status).toBe(201);

    const g = await t.services.knowledge.guidelinesFor(project.id, orgId);
    expect(g.docs.map((d) => d.title)).toEqual(['Zasady typescript', 'Zasady repo sklepu']);
    expect(g.text).toContain('# Organization guidelines\n\n## Zasady typescript\n\n### TypeScript');
    expect(g.text).toContain('# Guidelines of the project "Sklep"');
    expect(g.text).toContain('Commity po polsku.');

    const mp = g.docs[0]!;
    const detail = await call<{ source: string; canEdit: boolean; canDelete: boolean }>(owner.token, 'GET', `/docs/${mp.id}`);
    expect(detail.body).toMatchObject({ source: 'marketplace', canEdit: false, canDelete: false });
    expect((await call(owner.token, 'PATCH', `/docs/${mp.id}`, { body: 'zmiana' })).status).toBe(403);
    expect((await call<{ hits: unknown[] }>(owner.token, 'GET', '/search?q=strict')).body.hits).toHaveLength(1);

    expect((await call(bob.token, 'PUT', `/projects/${project.id}/rules/disabled`, { ids: [mp.id] })).status).toBe(403);
    const off = await call<{ disabled: string[] }>(owner.token, 'PUT', `/projects/${project.id}/rules/disabled`, { ids: [mp.id] });
    expect(off.body.disabled).toEqual([mp.id]);
    const rules = await call<{ orgGuidelines: { id: string; enabled: boolean }[]; projectRules: unknown[]; text: string; canManage: boolean }>(owner.token, 'GET', `/projects/${project.id}/rules`);
    expect(rules.body.orgGuidelines).toEqual([expect.objectContaining({ id: mp.id, enabled: false })]);
    expect(rules.body.projectRules).toHaveLength(1);
    expect(rules.body.text).not.toContain('strict mode');
    expect(rules.body.canManage).toBe(true);
    expect((await call<{ canManage: boolean }>(bob.token, 'GET', `/projects/${project.id}/rules`)).body.canManage).toBe(false);

    expect((await t.services.knowledge.guidelinesFor(null, orgId)).text).toContain('strict mode');
  });

  it('updates on new version and removes on uninstall', async () => {
    await mkdir(join(guidelineDir, 'typescript', '1.1.0'), { recursive: true });
    await writeFile(join(guidelineDir, 'typescript', '1.1.0', 'GUIDELINE.md'), '# TypeScript\n\n- no any\n');
    installs.splice(0, installs.length, installation('typescript', '1.1.0'));
    const updated = t.bus.waitFor('knowledge.doc.changed', (p) => p.change === 'updated' && p.doc.type === 'guideline');
    await t.bus.emit('marketplace.updated', { installation: installs[0]!, fromVersion: '1.0.0', updatedBy: installs[0]!.installedBy });
    expect((await updated).doc.body).toContain('no any');
    const g = await t.services.knowledge.guidelinesFor(null, orgId);
    expect(g.docs[0]!.version).toBe(2);

    installs.splice(0, installs.length);
    const removed = t.bus.waitFor('knowledge.doc.changed', (p) => p.change === 'deleted' && p.doc.type === 'guideline');
    await t.bus.emit('marketplace.uninstalled', { orgId, kind: 'guideline', slug: 'typescript' });
    await removed;
    expect((await t.services.knowledge.guidelinesFor(null, orgId)).docs).toHaveLength(0);
  });
});

describe('project goals', () => {
  it('finds the goals of a project by their title among documents that mention them (D240)', async () => {
    const create = (projectId: string, title: string, body: string, type = 'prd') =>
      call<{ doc: KnowledgeDoc }>(owner.token, 'POST', '/docs', { scope: { kind: 'project', projectId }, type, title, body });
    const made = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name: 'Goals' } });
    const { id } = (made.json() as { project: Project }).project;
    const goals = await create(id, 'Project goals', 'Aktywne zespoły: 12 dziś, 40 do czerwca.', 'note');
    await create(project.id, 'Project goals', 'Another project', 'note');
    for (let i = 0; i < 10; i++) await create(id, `PRD: feature ${i}`, '**Project goal:** supports no goal. The project goals do not cover it. Project goals, project goals.');
    const hits = await t.services.knowledge.search({ orgId, query: 'Project goals', viewer: { kind: 'user', id: owner.id }, scopes: ['project'], projectId: id, limit: 8 });
    expect(hits[0]!.doc.id).toBe(goals.body.doc.id);
    expect(hits.filter((h) => h.doc.title === 'Project goals')).toHaveLength(1);
  });
});
