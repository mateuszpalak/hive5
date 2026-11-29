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
 * Code index end to end: a local git repository connected to a project (repoUrl file://…),
 * opt-in, sync through the shallow mirror, full-text + semantic search, incremental re-index,
 * read access, permissions and switching off.
 */

let t: TestApp;
let repo: string;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
let projectId: string;

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    .toString()
    .trim();
function write(path: string, content: string | Buffer) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

async function call<T = Record<string, unknown>>(token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  const res = await t.app.inject({ method, url: `/api/knowledge${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function repoInfo(): Promise<CodeRepoInfo> {
  const res = await call<CodeIndexOverview>(ala.token, 'GET', '/code');
  return res.body.repos.find((r) => r.projectId === projectId)!;
}

async function waitFor(pred: (r: CodeRepoInfo) => boolean, what: string): Promise<CodeRepoInfo> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const r = await repoInfo();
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
});

afterAll(async () => {
  setEmbeddingBackendFactory(null);
  await t?.close();
  rmSync(repo, { recursive: true, force: true });
});

describe('code index', () => {
  it('lists connected repositories as not indexed until an admin opts in', async () => {
    const r = await repoInfo();
    expect(r).toMatchObject({ enabled: false, status: 'off', source: `file://${repo}`, chunks: 0 });
    const overview = (await call<CodeIndexOverview>(ala.token, 'GET', '/code')).body;
    expect(overview).toMatchObject({ available: true, canManage: true, semantic: true, intervalMinutes: 15 });
    expect((await call<CodeIndexOverview>(bob.token, 'GET', '/code')).body.canManage).toBe(false);
    expect((await search('searchDetailed')).body.hits).toEqual([]);
  });

  it('only admins switch indexing on', async () => {
    expect((await call(bob.token, 'PUT', `/code/${projectId}`, { enabled: true })).status).toBe(403);
    const res = await call<{ repo: CodeRepoInfo }>(ala.token, 'PUT', `/code/${projectId}`, { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.repo.enabled).toBe(true);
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
    expect(exact.body.hits[0]).toMatchObject({ path: 'src/service.ts', projectId, projectName: 'Sklep', language: 'ts', symbol: 'searchDetailed', startLine: 1, matchedBy: ['fulltext'] });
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
    expect(file.body.file).toMatchObject({ startLine: 4, endLine: 6, totalLines: 12 });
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
    expect((await call(ala.token, 'POST', `/code/${projectId}/sync`)).status).toBe(200);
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

  it('a project without a repository reports no-repo', async () => {
    const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(ala.token), payload: { name: 'Bez repo' } });
    const id = p.json().project.id as string;
    await call(ala.token, 'PUT', `/code/${id}`, { enabled: true });
    const deadline = Date.now() + 10_000;
    let r: CodeRepoInfo | undefined;
    while (Date.now() < deadline) {
      r = (await call<CodeIndexOverview>(ala.token, 'GET', '/code')).body.repos.find((x) => x.projectId === id);
      if (r?.status === 'no-repo') break;
      await new Promise((res) => setTimeout(res, 30));
    }
    expect(r).toMatchObject({ status: 'no-repo', source: null });
  });

  it('switching off removes the indexed code', async () => {
    await call(ala.token, 'PUT', `/code/${projectId}`, { enabled: false });
    const r = await repoInfo();
    expect(r).toMatchObject({ enabled: false, status: 'off', files: 0, chunks: 0 });
    expect((await search('verifyPasskey', '&mode=fulltext')).body.hits).toEqual([]);
  });
});
