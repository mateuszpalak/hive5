import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import {
  RUNNER_FEATURES,
  type AuthTokenResponse,
  type DevicePreviewsResponse,
  type PreviewVisitResponse,
  type RegisterDeviceResponse,
  type RepoEnvironmentsResponse,
  type RunPreview,
} from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { FakePreviewDevice } from './fake-preview-device.ts';

const COMMANDS = { setup: null, start: 'npm run dev', port: 5173, healthPath: '/', variables: [] };
const COOKIE = 'hive5_preview';

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

let t: TestApp;
let port: number;
let dirs: string[];
let admin: AuthTokenResponse;
let owner: AuthTokenResponse;
let viewer: AuthTokenResponse;
let stranger: AuthTokenResponse;
let orgId: string;
let projectId: string;
let repoId: string;
let device: { id: string; token: string };
let otherDevice: { id: string; token: string };
let fake: FakePreviewDevice;
let runId: string;
let taskId: string;
let app: Server;
let seenByApp: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[];
let appSockets: WebSocketServer;

async function api<T>(method: string, url: string, who: AuthTokenResponse, payload?: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api${url}`, headers: t.bearer(who.token), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

const previewUrl = () => `/runners/runs/${runId}/preview`;
const preview = async (who = owner) => (await api<{ preview: RunPreview | null }>('GET', previewUrl(), who)).body.preview;
const open = (who = owner) => api<{ preview: RunPreview; reason?: string }>('POST', previewUrl(), who, {});
const close = (who = owner) => api('DELETE', previewUrl(), who);

async function visitUrl(who: AuthTokenResponse): Promise<URL> {
  const { status, body } = await api<PreviewVisitResponse>('POST', `${previewUrl()}/visit`, who, {});
  expect(status).toBe(200);
  return new URL(body.url);
}

function send(o: { host: string; path?: string; method?: string; headers?: OutgoingHttpHeaders; body?: string }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: o.path ?? '/', method: o.method ?? 'GET', headers: { host: o.host, ...o.headers }, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += String(c)));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

const redeem = (url: URL, ticket = url.hash.slice(1), origin = url.origin) =>
  send({ host: url.host, path: url.pathname, method: 'POST', headers: { origin, 'content-type': 'text/plain' }, body: ticket });

async function enter(who: AuthTokenResponse): Promise<{ host: string; origin: string; cookie: string }> {
  const url = await visitUrl(who);
  const res = await redeem(url);
  expect(res.status).toBe(204);
  const [cookie = ''] = res.headers['set-cookie'] ?? [];
  expect(cookie).toMatch(/^hive5_preview=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
  return { host: url.host, origin: url.origin, cookie: cookie.split(';')[0]! };
}

function socketTo(at: { host: string; cookie?: string }, origin?: string): WebSocket {
  return new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: { host: at.host, ...(at.cookie ? { cookie: at.cookie } : {}), ...(origin ? { origin } : {}) } });
}

const statusOf = (ws: WebSocket) =>
  new Promise<number>((resolve) => {
    ws.on('error', () => {});
    ws.once('open', () => resolve(101));
    ws.once('unexpected-response', (_req, res: IncomingMessage) => resolve(res.statusCode ?? 0));
  });

async function connectedSocket(at: Awaited<ReturnType<typeof enter>>): Promise<{ ws: WebSocket; closed: Promise<void> }> {
  const ws = socketTo(at, at.origin);
  expect(await statusOf(ws)).toBe(101);
  return { ws, closed: new Promise((resolve) => ws.once('close', () => resolve())) };
}

async function allowEnvironment(): Promise<void> {
  const { environments } = (await api<RepoEnvironmentsResponse>('GET', '/runners/environments', owner)).body;
  const { fingerprint } = environments.find((e) => e.repoId === repoId)!;
  expect((await api('PUT', `/runners/repos/${repoId}/environment/consent`, owner, { fingerprint })).status).toBe(200);
}

async function startRun(): Promise<void> {
  const [agent] = await t.db<{ id: string }[]>`SELECT id FROM agents WHERE org_id = ${orgId} LIMIT 1`;
  taskId = crypto.randomUUID();
  const [run] = await t.db<{ id: string }[]>`
    INSERT INTO agent_runs (org_id, agent_id, acting_user_id, executor_user_id, status, provider, prompt, context, runner)
    VALUES (${orgId}, ${agent!.id}, ${owner.user.id}, ${owner.user.id}, 'running', 'claude', 'x', ${t.db.json({ projectId, taskId })}, ${`device:${device.id}`}) RETURNING id`;
  runId = run!.id;
  await t.db`INSERT INTO agent_run_shares (org_id, run_id, shared_with_user_id, shared_by) VALUES (${orgId}, ${runId}, ${viewer.user.id}, ${owner.user.id})`;
  await t.services.runners.deviceRunner(device.id)!.start(
    {
      runId,
      agentId: agent!.id,
      orgId,
      actingUserId: owner.user.id,
      prompt: 'x',
      systemPrompt: '',
      provider: 'claude',
      model: null,
      permissionMode: 'full',
      projectId,
      taskId,
      resumeSessionId: null,
      repo: { id: repoId, projectId, slug: 'web', name: 'web', githubRepo: null, defaultBranch: null, primary: true },
      workspace: 'task_worktree',
    },
    { event: () => {}, done: () => {} },
  );
  report('ready', 1);
  await waitUntil(async () => (await t.services.runners.runEnvironment(runId))?.state === 'ready');
}

const report = (state: string, seq: number) =>
  fake.send({
    t: 'run.environment',
    runId,
    seq,
    environment: { state, step: null, reason: null, url: state === 'ready' ? 'http://127.0.0.1:41000' : null, missing: [], exitCode: null, output: null },
  });

async function startApp(): Promise<number> {
  seenByApp = [];
  app = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += String(c)));
    req.on('end', () => {
      seenByApp.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url === '/redirect') return void res.writeHead(302, { location: `http://127.0.0.1:${(app.address() as AddressInfo).port}/next` }).end();
      if (req.url === '/elsewhere') return void res.writeHead(302, { location: `http://127.0.0.1:${port}/api/health` }).end();
      if (req.url === '/cookies') return void res.writeHead(200, { 'set-cookie': ['a=1; Domain=localhost', 'hive_session=evil', `${COOKIE}=evil`] }).end('ok');
      if (req.url === '/slow') return void res.writeHead(200).write('first');
      if (req.url === '/large') return void res.end('x'.repeat(3_000_000));
      res.writeHead(200, { 'content-type': 'text/html' }).end('the app');
    });
  });
  appSockets = new WebSocketServer({ server: app });
  appSockets.on('connection', (ws) => ws.on('message', (data) => ws.send(`echo ${String(data)}`)));
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  return (app.address() as AddressInfo).port;
}

async function connectDevice(features: readonly string[] = RUNNER_FEATURES): Promise<void> {
  const appPort = await startApp();
  fake = new FakePreviewDevice(`ws://127.0.0.1:${port}`, device.token, (id) => fake.send({ t: 'run.accepted', runId: id }));
  fake.appPort = appPort;
  await fake.online(features);
  await waitUntil(() => t.services.runners.supportsFeature(device.id, 'environments'));
}

const newDevice = async (name: string, who: AuthTokenResponse) => {
  const { device: d, token } = (await api<RegisterDeviceResponse>('POST', '/runners/devices', who, { name, os: 'linux' })).body;
  return { id: d.id, token };
};

beforeAll(async () => {
  dirs = [await writeFakePlugins(), await mkdtemp(join(tmpdir(), 'hive-preview-'))];
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: dirs[0]!, HIVE_CATALOG_DIR: dirs[1]!, HIVE_PREVIEW_URL: 'http://*.localhost:3560' } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  port = (t.app.server.address() as AddressInfo).port;
  admin = await t.login('ada@example.com', 'Ada');
  owner = await t.login('ben@example.com', 'Ben');
  viewer = await t.login('cyd@example.com', 'Cyd');
  stranger = await t.login('dee@example.com', 'Dee');
  fakeState().connected = true;
  [{ id: orgId }] = await t.db<[{ id: string }]>`SELECT id FROM orgs LIMIT 1`;
  projectId = (await api<{ project: { id: string } }>('POST', '/projects', admin, { name: 'Shop' })).body.project.id;
  repoId = (await api<{ repo: { id: string } }>('POST', `/projects/${projectId}/repos`, admin, { name: 'web', slug: 'web', source: 'acme/web' })).body.repo.id;
  await api('POST', '/agents', admin, { name: 'Coder', permissions: 'full' });
  device = await newDevice('Laptop', owner);
  otherDevice = await newDevice('Other', stranger);
});

beforeEach(async () => {
  await api('PUT', `/runners/repos/${repoId}/environment`, admin, COMMANDS);
  await allowEnvironment();
  await connectDevice();
  await startRun();
});

afterEach(async () => {
  await close();
  fake.close();
  appSockets.close();
  app.closeAllConnections();
  app.close();
  await waitUntil(() => !t.services.runners.supportsFeature(device.id, 'environments'));
});

afterAll(async () => {
  await t?.close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

describe('live preview (PLQ-913, D194)', () => {
  it('is off until the owner of the device opens it, and a reader of the run then sees the application', async () => {
    expect(await preview(viewer)).toMatchObject({ open: null, refusal: null, onMyDevice: false });
    expect((await api('POST', `${previewUrl()}/visit`, viewer, {})).status).toBe(409);
    expect((await open(viewer)).status).toBe(403);
    expect((await open()).body.preview.open).toMatchObject({ people: 0 });
    expect((await api<DevicePreviewsResponse>('GET', '/runners/previews', owner)).body.previews).toMatchObject([{ runId, deviceName: 'Laptop' }]);
    expect((await api<{ previews: RunPreview[] }>('GET', `/runners/tasks/${taskId}/previews`, viewer)).body.previews).toMatchObject([{ runId, onMyDevice: false }]);

    const at = await enter(viewer);
    const page = await send({ host: at.host, path: '/a/b?c=1', headers: { cookie: `${at.cookie}; app=1; hive_session=stolen`, referer: `${at.origin}/x`, 'x-forwarded-for': '1.2.3.4' } });
    expect(page).toMatchObject({ status: 200, body: 'the app' });
    expect(page.headers).toMatchObject({ 'cache-control': 'private, no-cache', 'cross-origin-opener-policy': 'same-origin', 'content-security-policy': "frame-ancestors 'self'" });
    expect(seenByApp).toHaveLength(1);
    expect(seenByApp[0]).toMatchObject({ url: '/a/b?c=1', headers: { host: `127.0.0.1:${fake.appPort}`, cookie: 'app=1' } });
    expect(JSON.stringify(seenByApp)).not.toMatch(/stolen|hive5_preview|1\.2\.3\.4|localhost/);
    expect((await preview())?.open?.people).toBe(1);
  });

  it('passes bodies, large answers and WebSockets', async () => {
    await open();
    const at = await enter(owner);
    await send({ host: at.host, path: '/form', method: 'POST', headers: { cookie: at.cookie, origin: at.origin }, body: 'a=1' });
    expect(seenByApp[0]).toMatchObject({ method: 'POST', body: 'a=1', headers: { origin: `http://127.0.0.1:${fake.appPort}` } });
    expect((await send({ host: at.host, path: '/large', headers: { cookie: at.cookie } })).body).toHaveLength(3_000_000);
    const { ws } = await connectedSocket(at);
    ws.send('hi');
    expect(String(await new Promise((resolve) => ws.once('message', resolve)))).toBe('echo hi');
    ws.close();
  });

  it('answers a stranger as if the run did not exist', async () => {
    await open();
    for (const method of ['GET', 'POST', 'DELETE']) expect((await api(method, previewUrl(), stranger, method === 'POST' ? {} : undefined)).status, method).toBe(404);
    expect((await api('POST', `${previewUrl()}/visit`, stranger, {})).status).toBe(404);
    expect((await api('POST', `${previewUrl()}/visit`, admin, {})).status, 'an admin who cannot read the run').toBe(404);
    expect((await api<{ previews: RunPreview[] }>('GET', `/runners/tasks/${taskId}/previews`, stranger)).body.previews).toEqual([]);
    expect((await close(viewer)).status).toBe(403);
    expect((await preview())?.open).not.toBeNull();
  });

  it('takes a ticket once, only from its own page, and only for its own preview', async () => {
    await open();
    const url = await visitUrl(viewer);
    expect(url.search).toBe('');
    const page = await send({ host: url.host, path: url.pathname });
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect((await redeem(url, undefined, 'http://localhost:3560')).status).toBe(403);
    expect((await redeem(url, 'x'.repeat(43))).status).toBe(401);
    expect((await redeem(url, 'x'.repeat(5000))).status).toBe(413);
    expect((await redeem(url)).status).toBe(204);
    expect((await redeem(url)).status, 'a used ticket').toBe(401);
    expect(seenByApp).toEqual([]);
  });

  it('forgets a ticket whose person lost the run meanwhile', async () => {
    await open();
    const url = await visitUrl(viewer);
    await t.db`DELETE FROM agent_run_shares WHERE run_id = ${runId}`;
    expect((await redeem(url)).status).toBe(401);
  });

  it('gives nothing without the cookie, and none of it to another site, a service worker or an odd request', async () => {
    await open();
    const { host, origin, cookie } = await enter(viewer);
    const refused: [string, number, Parameters<typeof send>[0]][] = [
      ['no cookie', 401, { host }],
      ['wrong cookie', 401, { host, headers: { cookie: `${COOKIE}=nope` } }],
      ['the Hive5 session', 401, { host, headers: { authorization: `Bearer ${owner.token}`, cookie: `hive_session=${owner.token}` } }],
      ['another site', 403, { host, headers: { cookie, 'sec-fetch-site': 'cross-site' } }],
      ['another preview', 403, { host, headers: { cookie, 'sec-fetch-site': 'same-site' } }],
      ['another origin', 403, { host, method: 'POST', headers: { cookie, origin: 'http://localhost:3560' } }],
      ['a service worker', 403, { host, path: '/sw.js', headers: { cookie, 'service-worker': 'script' } }],
      ['a full address', 403, { host, path: `http://127.0.0.1:${port}/api/health`, headers: { cookie } }],
      ['another method', 403, { host, path: '/', method: 'TRACE', headers: { cookie } }],
      ['a reserved path', 404, { host, path: '/.hive5/other', headers: { cookie } }],
      ['another label', 404, { host: `p${'0'.repeat(32)}.localhost`, headers: { cookie } }],
    ];
    for (const [what, status, o] of refused) expect((await send(o)).status, what).toBe(status);
    expect(await statusOf(socketTo({ host, cookie }))).toBe(403);
    expect(await statusOf(socketTo({ host, cookie }, 'http://localhost:3560'))).toBe(403);
    expect(await statusOf(socketTo({ host }, origin))).toBe(401);
    expect(seenByApp).toEqual([]);
  });

  it('never serves the Hive5 API or its cookie on the address of a preview', async () => {
    await open();
    const { host, cookie } = await enter(owner);
    const health = await send({ host, path: '/api/health', headers: { cookie } });
    expect(health.body, 'the path goes to the application').toBe('the app');
    expect((await send({ host: 'localhost:3560', path: '/api/health' })).body).toContain('ok');
    const headers = { origin: `http://${host}`, cookie: `hive_session=${owner.token}` };
    expect((await send({ host: 'localhost:3560', path: '/api/me', headers })).headers['access-control-allow-origin'], 'the page cannot read an answer').toBeUndefined();
    expect((await send({ host: 'localhost:3560', path: `/api${previewUrl()}`, method: 'DELETE', headers })).status, 'nor change anything').toBe(401);
  });

  it('keeps the application from reaching another port with headers or a redirect, and from setting cookies of Hive5', async () => {
    await open();
    const { host, cookie } = await enter(owner);
    const tricks = { cookie, 'x-forwarded-host': '127.0.0.1:5432', 'x-forwarded-port': '5432', forwarded: 'host=127.0.0.1:5432' };
    for (const path of ['//127.0.0.1:5432/', '/@127.0.0.1:5432/', '/..%2f..%2f', '/?url=http://127.0.0.1:5432']) expect((await send({ host, path, headers: tricks })).body, path).toBe('the app');
    expect(JSON.stringify(seenByApp.map((r) => r.headers))).not.toContain('5432');
    expect((await send({ host, path: '/redirect', headers: { cookie } })).headers['location']).toBe('/next');
    const elsewhere = await send({ host, path: '/elsewhere', headers: { cookie } });
    expect(elsewhere, 'the browser decides, nothing follows it on the device').toMatchObject({ status: 302, headers: { location: `http://127.0.0.1:${port}/api/health` }, body: '' });
    expect((await send({ host, path: '/cookies', headers: { cookie } })).headers['set-cookie']).toEqual(['a=1']);
  });

  it('accepts a data connection only from the device of the preview', async () => {
    await open();
    const { host, cookie } = await enter(owner);
    fake.connectionToken = otherDevice.token;
    const answer = send({ host, headers: { cookie } });
    await waitUntil(() => fake.seen.some((m) => m.t === 'preview.connect'));
    const asked = fake.seen.find((m) => m.t === 'preview.connect')!;
    fake.send({ t: 'preview.refused', previewId: asked.previewId, connectionId: 'connectionId' in asked ? asked.connectionId : '' });
    expect((await answer).status).toBe(502);
    expect(seenByApp).toEqual([]);
  });

  describe('ends open connections', () => {
    const slowAnswer = (at: Awaited<ReturnType<typeof enter>>) =>
      send({ host: at.host, path: '/slow', headers: { cookie: at.cookie } }).then(
        () => 'finished',
        () => 'cut',
      );

    async function watching(who: AuthTokenResponse) {
      const at = await enter(who);
      const slow = slowAnswer(at);
      await waitUntil(() => seenByApp.some((r) => r.url === '/slow'));
      return { at, slow, socket: await connectedSocket(at) };
    }

    const cases: [string, () => Promise<unknown>][] = [
      ['the owner closes it', () => close()],
      ['the run ends', () => t.bus.emit('agent.run.finished', { runId, agentId: crypto.randomUUID(), status: 'succeeded', result: null, error: null })],
      ['the device goes offline', async () => fake.close()],
      ['the application ends', async () => fake.send({ t: 'preview.closed', previewId: fake.seen[0]!.previewId, reason: 'app_ended' })],
      ['the time is up', async () => fake.send({ t: 'preview.closed', previewId: fake.seen[0]!.previewId, reason: 'expired' })],
      ['the environment changes', () => api('PUT', `/runners/repos/${repoId}/environment`, admin, { ...COMMANDS, port: 5174 })],
      ['the owner withdraws the consent', () => api('DELETE', `/runners/repos/${repoId}/environment/consent`, owner)],
    ];
    it.each(cases)('when %s', async (_what, end) => {
      await open();
      const { at, slow, socket } = await watching(viewer);
      await end();
      await socket.closed;
      expect(await slow).toBe('cut');
      expect((await send({ host: at.host, headers: { cookie: at.cookie } })).status).toBe(404);
      expect((await preview())?.open ?? null).toBeNull();
    });

    it('of the one person who lost the run, and only of them', async () => {
      await open();
      const [lost, kept] = [await watching(viewer), await connectedSocket(await enter(owner))];
      await t.db`DELETE FROM agent_run_shares WHERE run_id = ${runId}`;
      await lost.socket.closed;
      expect(await lost.slow).toBe('cut');
      expect((await send({ host: lost.at.host, headers: { cookie: lost.at.cookie } })).status).toBe(401);
      expect(kept.ws.readyState).toBe(WebSocket.OPEN);
      kept.ws.close();
    });

    it('of a person who signed out', async () => {
      const again = await t.login('cyd@example.com');
      await open();
      const { socket } = await watching(again);
      await t.app.inject({ method: 'POST', url: '/auth/logout', headers: t.bearer(again.token) });
      await socket.closed;
    });

    it('of a member removed from the organization', async () => {
      await open();
      const { socket } = await watching(viewer);
      const [before] = await t.db`DELETE FROM org_members WHERE org_id = ${orgId} AND user_id = ${viewer.user.id} RETURNING role`;
      await socket.closed;
      await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${orgId}, ${viewer.user.id}, ${before!['role'] as string})`;
    });
  });

  it('cannot be opened without a running application, a current consent or a device that has previews', async () => {
    await api('DELETE', `/runners/repos/${repoId}/environment/consent`, owner);
    expect((await open()).status).toBe(400);
    expect((await preview())?.refusal).toBe('needs_consent');
    await allowEnvironment();
    report('stopped', 2);
    await waitUntil(async () => (await preview())?.refusal === 'no_application');
    expect((await open()).status).toBe(400);
    expect(fake.seen).toEqual([]);
  });

  it('refuses a flood of guesses', async () => {
    await open();
    const { host } = await visitUrl(viewer);
    const statuses = await Promise.all(Array.from({ length: 70 }, () => send({ host }).then((r) => r.status)));
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });
});

describe('without a safe address', () => {
  it.each([
    [undefined, 'not_configured'],
    ['https://*.preview.example.com', 'unsafe_address'],
  ])('with %s nothing opens and the reason is shown', async (value, refusal) => {
    const other = await createTestApp({
      modules: ['agents', 'runners'],
      env: { HIVE_PLUGINS_DIR: dirs[0]!, HIVE_CATALOG_DIR: dirs[1]!, HIVE_BASE_URL: 'https://hive.example.com', ...(value ? { HIVE_PREVIEW_URL: value } : {}) },
    });
    try {
      const user = await other.login('ada@example.com', 'Ada');
      const [org] = await other.db<[{ id: string }]>`SELECT id FROM orgs LIMIT 1`;
      const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
        (await other.app.inject({ method, url: `/api${url}`, headers: other.bearer(user.token), ...(payload ? { payload } : {}) })).json();
      const project = (await call('POST', '/projects', { name: 'Shop' })).project.id as string;
      const repo = (await call('POST', `/projects/${project}/repos`, { name: 'web', slug: 'web', source: 'acme/web' })).repo.id as string;
      await call('PUT', `/runners/repos/${repo}/environment`, COMMANDS);
      const laptop = (await call('POST', '/runners/devices', { name: 'Laptop', os: 'linux' })).device.id as string;
      const agent = (await call('POST', '/agents', { name: 'Coder' })).agent.id as string;
      const [run] = await other.db<{ id: string }[]>`
        INSERT INTO agent_runs (org_id, agent_id, acting_user_id, executor_user_id, status, provider, prompt, context, runner)
        VALUES (${org.id}, ${agent}, ${user.user.id}, ${user.user.id}, 'running', 'claude', 'x', '{}', 'device:x') RETURNING id`;
      await other.db`
        INSERT INTO runner_run_environments (run_id, org_id, device_id, repo_id, project_id, report, fingerprint)
        VALUES (${run!.id}, ${org.id}, ${laptop}, ${repo}, ${project}, ${other.db.json({ state: 'ready' })}, 'x')`;
      expect((await call('GET', `/runners/runs/${run!.id}/preview`)).preview).toMatchObject({ refusal, open: null });
      expect((await other.app.inject({ method: 'POST', url: `/api/runners/runs/${run!.id}/preview`, headers: other.bearer(user.token), payload: {} })).statusCode).toBe(400);
    } finally {
      await other.close();
    }
  });
});
