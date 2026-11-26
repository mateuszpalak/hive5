import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers.ts';

const DEMO_MODULE = `
export async function register(ctx) {
  const calls = [];
  ctx.services.provide('tasks', {
    createTask: async (input) => ({ id: 'task-1', ...input }),
    updateTask: async () => { throw new Error('n/a'); },
    getTask: async () => null,
  });
  ctx.app.get('/ping', { preHandler: ctx.auth.requireOrgRole('member') }, async (req) => ({
    pong: true, module: ctx.name, org: ctx.auth.org(req).id, dataDir: ctx.dataDir,
  }));
  ctx.app.get('/uses-chat', { preHandler: ctx.auth.requireUser }, async () => ctx.services.chat.getChannelUserIds('x'));
  ctx.onReady(() => { globalThis.__demoReady = true; });
  ctx.onClose(() => { globalThis.__demoClosed = true; });
}
`;

describe('module loader', () => {
  let root: string;
  let t: TestApp;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-modules-'));
    await mkdir(join(root, 'demo'));
    await writeFile(join(root, 'demo', 'index.ts'), DEMO_MODULE);
    await mkdir(join(root, 'nocode'));
    await writeFile(join(root, 'nocode', 'README.md'), 'placeholder');
    t = await createTestApp({ modulesDir: root });
  });
  afterAll(async () => {
    await t.close();
    expect((globalThis as { __demoClosed?: boolean }).__demoClosed).toBe(true);
    await rm(root, { recursive: true, force: true });
  });

  it('registers modules with index.ts under /api/<name> and runs onReady', async () => {
    expect(t.modules.names).toEqual(['demo']);
    expect((globalThis as { __demoReady?: boolean }).__demoReady).toBe(true);
    const { token } = await t.login('ala@example.com');
    const res = await t.app.inject({ url: '/api/demo/ping', headers: t.bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ pong: true, module: 'demo' });
    expect(res.json().dataDir).toMatch(/demo$/);
    expect((await t.app.inject({ url: '/api/demo/ping' })).statusCode).toBe(401);
  });

  it('exposes provided services and maps missing ones to 503', async () => {
    await expect(t.services.tasks.createTask({ orgId: 'o', projectId: 'p', title: 'X' }, { kind: 'system' })).resolves.toMatchObject({ id: 'task-1' });
    const { token } = await t.login('jan@example.com');
    const res = await t.app.inject({ url: '/api/demo/uses-chat', headers: t.bearer(token) });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('service_unavailable');
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await t.app.inject({ url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });
});
