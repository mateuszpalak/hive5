import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.ts';
import { localRepoError, resolveGitRemote, resolveLocalRepo, type RepoSourcePolicy } from '../src/core/repo-sources.ts';
import { createTestApp, type TestApp } from './helpers.ts';

let base: string;
let policy: RepoSourcePolicy;
const lookup = async (host: string) => ({ 'git.public.test': ['2606:4700::1', '93.184.216.34'], 'github.com': ['140.82.121.4'], 'git.internal.test': ['10.0.0.5'] })[host] ?? [];

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'hive-roots-')));
  for (const dir of ['srv/shop', 'srv-other', 'data/code-index/x.git', 'outside']) mkdirSync(join(base, dir), { recursive: true });
  symlinkSync(join(base, 'outside'), join(base, 'srv/escape'));
  symlinkSync(join(base, 'data'), join(base, 'srv/data'));
  policy = { dataDir: join(base, 'data'), localRoots: [join(base, 'srv')], allowedPrivateHosts: [], lookup };
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('repository folders on the server', () => {
  it('reads only below the allowed roots, also through symbolic links and file:// addresses', async () => {
    await expect(resolveLocalRepo(policy, join(base, 'srv/shop'))).resolves.toBe(join(base, 'srv/shop'));
    for (const path of ['outside', 'srv-other', 'srv/escape', 'srv/data/code-index/x.git', 'data/code-index/x.git', 'srv/../outside'])
      await expect(resolveLocalRepo(policy, `${base}/${path}`), path).rejects.toThrow(/HIVE_REPO_ROOTS|data directory/);
    await expect(resolveGitRemote(policy, `file://${base}/outside`)).rejects.toThrow(/HIVE_REPO_ROOTS/);
    await expect(resolveGitRemote(policy, `file://${base}/srv/%65scape`)).rejects.toThrow(/HIVE_REPO_ROOTS/);
    await expect(resolveGitRemote(policy, `file://${base}/srv/shop`)).resolves.toMatchObject({ url: `file://${base}/srv/shop` });
    expect(localRepoError(policy, 'url', `file://${base}/outside`)).toMatch(/HIVE_REPO_ROOTS/);
    expect(localRepoError(policy, 'github', 'acme/shop')).toBeNull();
  });

  it('allows every folder but the data directory on a server only this machine can reach', async () => {
    const local = { ...policy, localRoots: null };
    await expect(resolveLocalRepo(local, join(base, 'outside'))).resolves.toBe(join(base, 'outside'));
    await expect(resolveLocalRepo(local, join(base, 'srv/data/code-index/x.git'))).rejects.toThrow(/data directory/);
  });

  it('derives the default from how the server is reachable', () => {
    const secrets = { DATABASE_URL: 'postgres://hive:a-long-enough-password@db/hive', SESSION_SECRET: 'x'.repeat(40) };
    const roots = (env: Record<string, string>) => loadConfig({ ...secrets, ...env }).repoSources.localRoots;
    expect(roots({ NODE_ENV: 'development' })).toBeNull();
    expect(roots({ NODE_ENV: 'development', HOST: '0.0.0.0' })).toEqual([]);
    expect(roots({ NODE_ENV: 'development', HIVE_BASE_URL: 'https://hive.example.com' })).toEqual([]);
    expect(roots({ NODE_ENV: 'production' })).toEqual([]);
    expect(roots({ NODE_ENV: 'production', HIVE_REPO_ROOTS: '/srv/Repos, /mnt/git' })).toEqual(['/srv/Repos', '/mnt/git']);
    expect(() => roots({ HIVE_REPO_ROOTS: 'repos' })).toThrow(/absolute/);
  });
});

describe('git remotes', () => {
  it('refuses private hosts unless the operator lists them', async () => {
    for (const url of ['https://git.internal.test/a.git', 'https://169.254.169.254/a.git', 'https://[::1]/a.git', 'ssh://git@10.0.0.5/a.git', 'git@git.internal.test:a.git', 'git@127.0.0.1:a.git'])
      await expect(resolveGitRemote(policy, url), url).rejects.toThrow(/private or local network/);
    const listed = await resolveGitRemote({ ...policy, allowedPrivateHosts: ['git.internal.test'] }, 'https://git.internal.test/a.git');
    expect(listed.gitArgs.join(' ')).not.toContain('curloptResolve');
  });

  it('pins the checked address for https and ssh and does not follow redirects to other hosts', async () => {
    const https = await resolveGitRemote(policy, 'https://git.public.test:8443/a.git');
    expect(https.gitArgs).toContain('http.curloptResolve=git.public.test:8443:[2606:4700::1],93.184.216.34');
    expect(https.gitArgs).toContain('http.followRedirects=false');
    expect((await resolveGitRemote(policy, 'https://github.com/acme/shop.git')).gitArgs).toContain('http.followRedirects=initial');
    const ssh = await resolveGitRemote(policy, 'ssh://git@git.public.test:2222/a.git');
    expect(ssh.env['GIT_SSH_COMMAND']).toBe("ssh -o BatchMode=yes -o HostName=93.184.216.34 -o 'HostKeyAlias=[git.public.test]:2222'");
  });

  it('refuses hosts that could be read differently by git or the shell', async () => {
    for (const url of ["git@a'b:x", 'git@$(id):x', 'ssh://git@-oProxyCommand=x/a', 'ssh://git@%31%30.0.0.5/a', 'ext::sh', 'http://git.public.test/a.git'])
      await expect(resolveGitRemote(policy, url), url).rejects.toThrow();
  });

  it('gives git arguments that the installed git accepts', async () => {
    const { gitArgs } = await resolveGitRemote(policy, 'https://git.public.test/a.git');
    expect(
      execFileSync('git', [...gitArgs, 'config', '--get', 'http.curloptResolve'])
        .toString()
        .trim(),
    ).toContain('git.public.test:443:');
  });
});

describe('project repositories over the API', () => {
  let t: TestApp;
  let token: string;
  beforeAll(async () => {
    t = await createTestApp({ modules: [], env: { HIVE_REPO_ROOTS: join(base, 'srv') } });
    token = (await t.login('ala@example.com', 'Ala')).token;
  });
  afterAll(() => t.close());
  const send = (method: 'POST' | 'PATCH', url: string, payload: object) => t.app.inject({ method, url, headers: t.bearer(token), payload });

  it('checks the folder and the branch on every way to store them', async () => {
    const outside = join(base, 'outside');
    for (const settings of [{ repoPath: outside }, { repoPath: `${base}/srv/../outside` }, { repoUrl: `file://${outside}` }, { githubRepo: 'acme/shop', defaultBranch: '--upload-pack=x' }])
      expect((await send('POST', '/api/projects', { name: `P ${JSON.stringify(settings).length}`, settings })).statusCode, JSON.stringify(settings)).toBe(400);

    const created = await send('POST', '/api/projects', { name: 'Shop', settings: { repoPath: join(base, 'srv/shop'), defaultBranch: 'main' } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json<{ project: { id: string } }>().project;
    expect((await send('PATCH', `/api/projects/${id}`, { settings: { repoPath: outside } })).statusCode).toBe(400);
    expect((await send('PATCH', `/api/projects/${id}`, { settings: { defaultBranch: '-x' } })).statusCode).toBe(400);
    expect((await send('POST', `/api/projects/${id}/repos`, { name: 'x', sourceKind: 'path', source: outside })).statusCode).toBe(400);
    const { repos } = (await t.app.inject({ method: 'GET', url: `/api/projects/${id}/repos`, headers: t.bearer(token) })).json<{ repos: { id: string; source: string }[] }>();
    expect(repos.map((r) => r.source)).toEqual([join(base, 'srv/shop')]);
    expect((await send('PATCH', `/api/projects/${id}/repos/${repos[0]!.id}`, { sourceKind: 'url', source: `file://${outside}` })).statusCode).toBe(400);
  });

  it('keeps a stored repository editable after its folder is no longer allowed', async () => {
    const created = await send('POST', '/api/projects', { name: 'Old', settings: { repoPath: join(base, 'srv/shop') } });
    const { id } = created.json<{ project: { id: string } }>().project;
    await t.db`UPDATE project_repos SET source = '/elsewhere' WHERE project_id = ${id}`;
    const [repo] = await t.db<{ id: string }[]>`SELECT id FROM project_repos WHERE project_id = ${id}`;
    expect((await send('PATCH', `/api/projects/${id}/repos/${repo!.id}`, { name: 'renamed' })).statusCode).toBe(200);
  });
});
