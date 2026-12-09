import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CodeIndexOverview, CodeRepoInfo, CodeSearchResult, KnowledgeService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { setEmbeddingBackendFactory } from '../semantic/config.ts';
import { createFakeBackend } from '../semantic/fake-embedder.ts';
import { MCP_TOOLS } from '../mcp.ts';

/**
 * Code index end to end: a local git repository connected to a project (repoUrl file://…, which
 * becomes the project's primary repository), on by default for the primary repository (PLQ-454,
 * D36), sync through the shallow mirror, full-text + semantic search, incremental re-index, read
 * access, permissions, a second repository (opt-in, `repo` filter) and switching off.
 */

let t: TestApp;
let repo: string;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
let projectId: string;
let repoId: string;
let repo2: string;

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    .toString()
    .trim();
function write(path: string, content: string | Buffer) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

async function call<T = Record<string, unknown>>(token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, base = '/api/knowledge') {
  const res = await t.app.inject({ method, url: `${base}${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function repoInfo(id = repoId): Promise<CodeRepoInfo> {
  const res = await call<CodeIndexOverview>(ala.token, 'GET', '/code');
  return res.body.repos.find((r) => r.repoId === id)!;
}

async function waitFor(pred: (r: CodeRepoInfo) => boolean, what: string, id = repoId): Promise<CodeRepoInfo> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const r = await repoInfo(id);
    if (pred(r)) return r;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}: ${JSON.stringify(r)}`);
    await new Promise((res) => setTimeout(res, 30));
  }
}

const search = (q: string, extra = '') => call<CodeSearchResult>(ala.token, 'GET', `/code/search?q=${encodeURIComponent(q)}${extra}`);

beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'hive-code-'));
  git('init', '-q', '-b', 'main');
  write(
    'src/service.ts',
    [
      "import { db } from './db';",
      '',
      '/** Detailed search over documents. */',
      'export async function searchDetailed(query: string) {',
      '  return db.query(query);',
      '}',
      '',
      'export class QueueWorker {',
      '  run() {',
      "    return 'working';",
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  // uses of searchDetailed rank below its declaration
  write('src/caller.ts', "import { searchDetailed } from './service';\n\nexport const run = () => [searchDetailed('a'), searchDetailed('b'), searchDetailed('c')];\n");
  write('src/auth.ts', '// authenticate the user with a password\nexport function check(p: string) {\n  return p.length > 8;\n}\n');
  write('docs/README.md', '# Hive\n\nDeploy with docker compose.\n');
  write('node_modules/lib/index.js', 'export const hidden = 1;\n');
  write('package-lock.json', '{"lockfileVersion": 3}\n');
  write('assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  write('data/blob.ts', Buffer.from([0x63, 0x6f, 0x00, 0x6e, 0x73, 0x74]));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  setEmbeddingBackendFactory(() => createFakeBackend({ synonyms: { authenticate: 'auth', logowanie: 'auth', zalogować: 'auth' } }));
  t = await createTestApp({ modules: ['knowledge'] });
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bob@example.com', 'Bob');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(ala.token) })).json().orgs[0].id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(ala.token), payload: { name: 'Sklep', settings: { repoUrl: `file://${repo}` } } });
  projectId = p.json().project.id;
  const repos = await call<{ repos: { id: string; primary: boolean }[] }>(ala.token, 'GET', `/projects/${projectId}/repos`, undefined, '/api');
  repoId = repos.body.repos.find((r) => r.primary)!.id;

  // a second repository for the same project (added after the project, not primary)
  repo2 = mkdtempSync(join(tmpdir(), 'hive-code2-'));
  const git2 = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo2, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git2('init', '-q', '-b', 'main');
  mkdirSync(join(repo2, 'lib'), { recursive: true });
  writeFileSync(join(repo2, 'lib/payments.ts'), 'export function chargeCard(amount: number) {\n  return amount > 0;\n}\n\n// searchDetailed lives in the shop\n');
  git2('add', '-A');
  git2('commit', '-q', '-m', 'init');
});

afterAll(async () => {
  setEmbeddingBackendFactory(null);
  await t?.close();
  rmSync(repo, { recursive: true, force: true });
  rmSync(repo2, { recursive: true, force: true });
});

describe('code index', () => {
  it('indexes the primary repository of a project by default (D36)', async () => {
    const r = await repoInfo();
    expect(r).toMatchObject({ repoId, projectId, projectName: 'Sklep', primary: true, enabled: true, source: `file://${repo}` });
    const overview = (await call<CodeIndexOverview>(ala.token, 'GET', '/code')).body;
    expect(overview).toMatchObject({ available: true, canManage: true, semantic: true, intervalMinutes: 15 });
    expect(overview.projects?.map((p) => p.id)).toContain(projectId);
    expect((await call<CodeIndexOverview>(bob.token, 'GET', '/code')).body.canManage).toBe(false);
  });

  it('only admins switch indexing of a repository', async () => {
    expect((await call(bob.token, 'PUT', `/code/repos/${repoId}`, { enabled: false })).status).toBe(403);
    expect((await call(bob.token, 'PUT', `/code/${projectId}`, { enabled: false })).status).toBe(403);
    expect((await call(ala.token, 'PUT', `/code/repos/00000000-0000-4000-8000-00000000abcd`, { enabled: true })).status).toBe(404);
    const res = await call<{ repo: CodeRepoInfo }>(ala.token, 'PUT', `/code/repos/${repoId}`, { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.repo).toMatchObject({ repoId, enabled: true });
  });

  it('syncs the default branch: code files only, with skip reasons', async () => {
    const r = await waitFor((x) => x.status === 'ready', 'first sync');
    expect(r.branch).toBe('main');
    expect(r.indexedCommit).toBe(git('rev-parse', 'HEAD'));
    expect(r.files).toBe(4); // service.ts, caller.ts, auth.ts, README.md
    expect(r.skipped).toMatchObject({ vendored: 2, unsupported: 1, binary: 1 });
    expect(r.chunks).toBeGreaterThanOrEqual(3);
  });

  it('finds identifiers, their camelCase parts and paths (full-text)', async () => {
    const exact = await search('searchDetailed', '&mode=fulltext');
    expect(exact.body.mode).toBe('fulltext');
    expect(exact.body.hits[0]).toMatchObject({
      path: 'src/service.ts',
      projectId,
      projectName: 'Sklep',
      repoId,
      repoSlug: (await repoInfo()).repoSlug,
      language: 'ts',
      symbol: 'searchDetailed',
      startLine: 1,
      matchedBy: ['fulltext'],
    });
    expect(exact.body.hits[0]!.snippet).toContain('export async function searchDetailed');
    expect((await search('detailed search', '&mode=fulltext')).body.hits[0]?.path).toBe('src/service.ts');
    expect((await search('queue worker', '&mode=fulltext')).body.hits[0]?.path).toBe('src/service.ts');
    expect((await search('docker compose', '&mode=fulltext')).body.hits[0]?.path).toBe('docs/README.md');
    expect((await search('hidden', '&mode=fulltext')).body.hits).toEqual([]); // node_modules is never indexed
    expect((await search('searchDetailed', '&mode=fulltext&language=markdown')).body.hits).toEqual([]);
    expect((await search('check', '&mode=fulltext&path=src/')).body.hits.map((h) => h.path)).toContain('src/auth.ts');
  });

  it('embeds chunks in the background and finds code by meaning', async () => {
    await waitFor((x) => x.embedded === x.chunks && x.chunks > 0, 'embeddings');
    const res = await search('logowanie', '&mode=semantic');
    expect(res.body.mode).toBe('semantic');
    expect(res.body.hits[0]).toMatchObject({ path: 'src/auth.ts', matchedBy: ['semantic'] });
    const hybrid = await search('logowanie');
    expect(hybrid.body.mode).toBe('hybrid');
    expect(hybrid.body.hits[0]?.path).toBe('src/auth.ts');
  });

  it('reads indexed files only', async () => {
    const file = await call<{ file: { content: string; totalLines: number; startLine: number; endLine: number } }>(
      ala.token,
      'GET',
      `/code/file?projectId=${projectId}&path=src/service.ts&start=4&end=6`,
    );
    expect(file.status).toBe(200);
    expect(file.body.file).toMatchObject({ startLine: 4, endLine: 6, totalLines: 12, repoId });
    expect((await call(ala.token, 'GET', `/code/file?repoId=${repoId}&path=src/service.ts`)).status).toBe(200);
    expect((await call(ala.token, 'GET', `/code/file?path=src/service.ts`)).status).toBe(400);
    expect(file.body.file.content.split('\n')[0]).toBe('export async function searchDetailed(query: string) {');
    expect((await call(ala.token, 'GET', `/code/file?projectId=${projectId}&path=node_modules/lib/index.js`)).status).toBe(404);
    expect((await call(ala.token, 'GET', `/code/file?projectId=${projectId}&path=../../etc/passwd`)).status).toBe(404);
  });

  it('re-indexes incrementally after a new commit', async () => {
    const before = (await search('docker compose', '&mode=fulltext')).body.hits[0]!.id;
    write('src/auth.ts', '// authenticate the user with a passkey\nexport function verifyPasskey(p: string) {\n  return p.length > 8;\n}\n');
    git('rm', '-q', 'src/service.ts');
    git('add', '-A');
    git('commit', '-q', '-m', 'passkeys');
    expect((await call(ala.token, 'POST', `/code/repos/${repoId}/sync`)).status).toBe(200);
    const r = await waitFor((x) => x.status === 'ready' && x.indexedCommit === git('rev-parse', 'HEAD'), 'second sync');
    expect(r.files).toBe(3);
    expect((await search('searchDetailed', '&mode=fulltext')).body.hits.map((h) => h.path)).toEqual(['src/caller.ts']);
    expect((await search('verifyPasskey', '&mode=fulltext')).body.hits[0]?.path).toBe('src/auth.ts');
    // unchanged file: same chunk (and vector) kept
    expect((await search('docker compose', '&mode=fulltext')).body.hits[0]!.id).toBe(before);
  });

  it('agents and MCP search through the knowledge service; outsiders are refused', async () => {
    const knowledge = t.services.get('knowledge') as KnowledgeService;
    const agentHits = await knowledge.searchCode!({ orgId, query: 'verifyPasskey', viewer: { kind: 'agent', id: '00000000-0000-4000-8000-000000000001' }, mode: 'fulltext' });
    expect(agentHits.hits[0]?.path).toBe('src/auth.ts');
    expect(MCP_TOOLS.map((tool) => tool.name)).toEqual(expect.arrayContaining(['search_code', 'read_code']));

    const eve = await t.login('eve@example.com', 'Eve');
    await t.db`DELETE FROM org_members WHERE user_id = ${eve.user.id} AND org_id = ${orgId}`;
    await expect(knowledge.searchCode!({ orgId, query: 'verifyPasskey', viewer: { kind: 'user', id: eve.user.id } })).rejects.toThrow();
  });

  it('skips the org while the knowledge module is off and catches up when it is on again (PLQ-640, D86)', async () => {
    const code = (t.services.get('knowledge') as unknown as { code: { requestSync(id: string): void; drainSync(): Promise<void>; embedPending(e: unknown): Promise<number> } }).code;
    const indexed = async () => (await t.db<{ indexedCommit: string | null }[]>`SELECT indexed_commit FROM knowledge_code_repos WHERE repo_id = ${repoId}`)[0]!.indexedCommit;
    const before = await indexed();
    const toggle = async (enabled: boolean) =>
      expect((await t.app.inject({ method: 'PUT', url: `/api/orgs/${orgId}/modules/knowledge`, headers: t.bearer(ala.token), payload: { enabled } })).statusCode).toBe(200);
    await toggle(false);
    try {
      write('src/late.ts', 'export const lateArrival = 1;\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'late');
      // due on the schedule and asked for by hand: neither syncs while the module is off
      await t.db`UPDATE knowledge_code_repos SET last_synced_at = NULL WHERE repo_id = ${repoId}`;
      code.requestSync(repoId);
      await code.drainSync();
      expect(await indexed()).toBe(before);
      // the routes are off too; the index itself is kept
      expect((await call(ala.token, 'GET', '/code')).status).toBe(404);
      expect((await t.db`SELECT 1 FROM knowledge_code_chunks WHERE repo_id = ${repoId} LIMIT 1`).length).toBe(1);
    } finally {
      await toggle(true);
    }
    await code.drainSync();
    const r = await waitFor((x) => x.status === 'ready' && x.indexedCommit === git('rev-parse', 'HEAD'), 'sync after switching on');
    expect(r.indexedCommit).not.toBe(before);
    expect((await search('lateArrival', '&mode=fulltext')).body.hits[0]?.path).toBe('src/late.ts');
  });

  it('a second repository starts off, is switched on separately and is searched with `repo`', async () => {
    const created = await call<{ repo: { id: string; primary: boolean } }>(
      ala.token,
      'POST',
      `/projects/${projectId}/repos`,
      { name: 'Płatności', slug: 'payments', sourceKind: 'url', source: `file://${repo2}`, role: 'service' },
      '/api',
    );
    expect(created.status).toBe(201);
    const id = created.body.repo.id;
    expect(created.body.repo.primary).toBe(false);
    expect(await repoInfo(id)).toMatchObject({ repoId: id, repoSlug: 'payments', primary: false, enabled: false, status: 'off', projectId });

    expect((await call(ala.token, 'PUT', `/code/repos/${id}`, { enabled: true })).status).toBe(200);
    await waitFor((x) => x.status === 'ready', 'second repository sync', id);
    // the first repository keeps its index
    expect((await repoInfo()).status).toBe('ready');

    const all = await search('searchDetailed', '&mode=fulltext');
    expect(new Set(all.body.hits.map((h) => h.repoSlug))).toEqual(new Set([(await repoInfo()).repoSlug, 'payments']));
    const only = await search('searchDetailed', `&mode=fulltext&projectId=${projectId}&repo=payments`);
    expect(only.body.hits.map((h) => [h.repoSlug, h.path])).toEqual([['payments', 'lib/payments.ts']]);
    expect((await search('searchDetailed', `&mode=fulltext&repoId=${id}`)).body.hits.map((h) => h.path)).toEqual(['lib/payments.ts']);
    expect((await search('chargeCard', '&mode=fulltext&repo=payments')).body.hits[0]?.repoId).toBe(id);
    expect((await search('chargeCard', '&repo=nope')).status).toBe(404);

    // read: by repository slug, by id; with only the project, a file of a non-primary repository is found too
    expect((await call(ala.token, 'GET', `/code/file?projectId=${projectId}&repo=payments&path=lib/payments.ts`)).status).toBe(200);
    expect((await call(ala.token, 'GET', `/code/file?repoId=${id}&path=src/caller.ts`)).status).toBe(404);
    expect((await call<{ file: { repoId: string } }>(ala.token, 'GET', `/code/file?projectId=${projectId}&path=lib/payments.ts`)).body.file.repoId).toBe(id);

    const knowledge = t.services.get('knowledge') as KnowledgeService;
    const viaService = await knowledge.readCode!({
      orgId,
      viewer: { kind: 'agent', id: '00000000-0000-4000-8000-000000000001' },
      projectId,
      repo: 'payments',
      path: 'lib/payments.ts',
      startLine: 1,
      endLine: 1,
    });
    expect(viaService?.content).toBe('export function chargeCard(amount: number) {');

    // deleting the repository removes its index
    expect((await call(ala.token, 'DELETE', `/projects/${projectId}/repos/${id}`, undefined, '/api')).status).toBe(200);
    expect(await repoInfo(id)).toBeUndefined();
    expect((await search('chargeCard', '&mode=fulltext')).body.hits).toEqual([]);
    expect((await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM knowledge_code_chunks WHERE repo_id = ${id}`)[0]!.n).toBe(0);
  });

  it('a project without a repository has no rows; the per-project route refuses it', async () => {
    const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(ala.token), payload: { name: 'Bez repo' } });
    const id = p.json().project.id as string;
    expect((await call(ala.token, 'PUT', `/code/${id}`, { enabled: true })).status).toBe(400);
    const overview = (await call<CodeIndexOverview>(ala.token, 'GET', '/code')).body;
    expect(overview.repos.some((r) => r.projectId === id)).toBe(false);
    expect(overview.projects?.some((x) => x.id === id)).toBe(true);
  });

  it('the per-project route (before PLQ-454) switches the primary repository', async () => {
    const res = await call<{ repo: CodeRepoInfo }>(ala.token, 'PUT', `/code/${projectId}`, { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.repo).toMatchObject({ repoId, primary: true, enabled: true });
  });

  it('switching off removes the indexed code', async () => {
    await call(ala.token, 'PUT', `/code/repos/${repoId}`, { enabled: false });
    const r = await repoInfo();
    expect(r).toMatchObject({ enabled: false, status: 'off', files: 0, chunks: 0 });
    expect((await search('verifyPasskey', '&mode=fulltext')).body.hits).toEqual([]);
  });
});
