import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { wsServerControlMessageSchema, type HiveEventMap, type ModulesResponse, type OrgWithRole } from '@hive/contracts';
import { SERVER_SRC } from '../src/core/config.ts';
import { readManifest } from '../src/core/modules.ts';
import { isModuleOn, moduleOff } from '../src/core/org-modules.ts';
import { createServiceRegistry } from '../src/core/services.ts';
import { createTestApp, type TestApp } from './helpers.ts';

const moduleSource = (manifest: string) => `
export const manifest = ${manifest};
export async function register(ctx) {
  ctx.app.get('/ping', { preHandler: ctx.auth.requireOrgRole('member') }, async () => ({ pong: ctx.name }));
}
`;

describe('module registry and per-org switch', () => {
  let root: string;
  let t: TestApp;
  let owner: { token: string; userId: string; orgId: string };
  let member: { token: string };
  let outsider: { token: string; orgId: string };
  const events: HiveEventMap['modules.changed'][] = [];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-org-modules-'));
    const write = async (name: string, src: string) => {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'index.ts'), src);
    };
    await write('base', moduleSource(`{ id: 'base', optional: false, requires: [] }`));
    await write('opta', moduleSource(`{ id: 'opta', optional: true }`));
    await write('optb', moduleSource(`{ id: 'optb', optional: true, requires: ['opta'] }`));
    await write('legacy', `export async function register(ctx) { ctx.app.get('/ping', { preHandler: ctx.auth.requireOrgRole('member') }, async () => ({ pong: true })); }`);
    t = await createTestApp({ modulesDir: root });
    t.bus.on('modules.changed', (payload) => void events.push(payload));

    const a = await t.login('ala@example.com');
    const orgs = (await t.app.inject({ url: '/api/orgs', headers: t.bearer(a.token) })).json() as { orgs: OrgWithRole[] };
    owner = { token: a.token, userId: a.user.id, orgId: orgs.orgs[0]!.id };
    const j = await t.login('jan@example.com');
    member = { token: j.token };
    const o = await t.login('ola@example.com');
    const [other] = await t.db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Elsewhere', 'elsewhere') RETURNING id`;
    await t.db`DELETE FROM org_members WHERE user_id = ${o.user.id}`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${other!.id}, ${o.user.id}, 'owner')`;
    outsider = { token: o.token, orgId: other!.id };
  });
  afterAll(async () => {
    await t.close();
    await rm(root, { recursive: true, force: true });
  });

  const put = (token: string, id: string, enabled: unknown, orgId = owner.orgId) =>
    t.app.inject({ method: 'PUT', url: `/api/orgs/${orgId}/modules/${id}`, headers: t.bearer(token), payload: { enabled } });
  const list = async (token: string, orgId?: string) =>
    (await t.app.inject({ url: '/api/modules', headers: { ...t.bearer(token), ...(orgId ? { 'x-hive-org': orgId } : {}) } })).json() as ModulesResponse;
  const ping = (token: string | null, id: string, orgId?: string) =>
    t.app.inject({ url: `/api/${id}/ping`, headers: { ...(token ? t.bearer(token) : {}), ...(orgId ? { 'x-hive-org': orgId } : {}) } });

  it('lists the loaded modules, all on by default', async () => {
    expect((await t.app.inject({ url: '/api/modules' })).statusCode).toBe(401);
    expect((await list(member.token)).modules).toEqual([
      { id: 'base', optional: false, requires: [], enabled: true },
      { id: 'legacy', optional: false, requires: [], enabled: true },
      { id: 'opta', optional: true, requires: [], enabled: true },
      { id: 'optb', optional: true, requires: ['opta'], enabled: true },
    ]);
    expect(t.services.modules.manifests().map((m) => m.id)).toEqual(['base', 'legacy', 'opta', 'optb']);
    expect((await ping(member.token, 'optb')).statusCode).toBe(200);
  });

  it('lets only an admin or owner switch, validates the body and refuses core and unknown modules', async () => {
    expect((await put(member.token, 'optb', false)).statusCode).toBe(403);
    expect((await put(owner.token, 'optb', 'no')).statusCode).toBe(400);
    const core = await put(owner.token, 'base', false);
    expect(core.statusCode).toBe(409);
    expect(core.json().error.code).toBe('conflict');
    expect((await put(owner.token, 'nope', false)).statusCode).toBe(404);
    expect((await put(owner.token, 'Bad_Id', false)).statusCode).toBe(400);
    expect(events).toHaveLength(0);
  });

  it('refuses turning off a module an enabled module requires, with the dependents', async () => {
    const res = await put(owner.token, 'opta', false);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'module_dependency', details: { module: 'opta', dependents: ['optb'] }, key: 'moduleRequiredBy' });
    expect(await t.services.modules.isEnabled(owner.orgId, 'opta')).toBe(true);
  });

  it('switches a module off: 404 module_off for members of that org only, audited, announced', async () => {
    const res = await put(owner.token, 'optb', false);
    expect(res.statusCode).toBe(200);
    expect((res.json() as ModulesResponse).modules.find((m) => m.id === 'optb')?.enabled).toBe(false);

    const off = await ping(member.token, 'optb');
    expect(off.statusCode).toBe(404);
    expect(off.json().error).toMatchObject({ code: 'module_off', key: 'moduleOff', details: { module: 'optb' } });
    expect((await ping(member.token, 'opta')).statusCode).toBe(200);
    expect((await ping(outsider.token, 'optb', outsider.orgId)).statusCode).toBe(200);
    expect((await ping(null, 'optb')).statusCode).toBe(401);
    const stranger = await ping(outsider.token, 'optb', owner.orgId);
    expect(stranger.statusCode).toBe(403);
    expect(stranger.json().error.code).toBe('forbidden');

    expect(await t.services.modules.offIds(owner.orgId)).toEqual(['optb']);
    expect(await t.services.modules.offIds(outsider.orgId)).toEqual([]);
    expect(await isModuleOn(t, owner.orgId, 'optb')).toBe(false);
    expect(await isModuleOn(t, owner.orgId, 'opta')).toBe(true);
    expect(await isModuleOn(t, outsider.orgId, 'optb')).toBe(true);
    const audit = await t.db<{ action: string; target: string; data: unknown; actorId: string }[]>`
      SELECT action, target, data, actor_id FROM audit_log WHERE action = 'org.module.toggle'`;
    expect(audit).toEqual([{ action: 'org.module.toggle', target: 'optb', data: { enabled: false }, actorId: owner.userId }]);
    await t.bus.idle();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ orgId: owner.orgId, moduleId: 'optb', enabled: false });
    expect(events[0]!.modules.find((m) => m.id === 'optb')?.enabled).toBe(false);

    expect((await put(owner.token, 'optb', false)).statusCode).toBe(200);
    await t.bus.idle();
    expect(events).toHaveLength(1);
  });

  it('refuses turning on a module whose requirement is off, then restores both', async () => {
    expect((await put(owner.token, 'opta', false)).statusCode).toBe(200);
    const res = await put(owner.token, 'optb', true);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'module_dependency', details: { module: 'optb', missing: ['opta'] } });

    expect((await put(owner.token, 'opta', true)).statusCode).toBe(200);
    expect((await put(owner.token, 'optb', true)).statusCode).toBe(200);
    expect((await ping(member.token, 'optb')).statusCode).toBe(200);
    expect((await list(owner.token)).modules.every((m) => m.enabled)).toBe(true);
  });

  it('sends the modules that are off in the WS hello', async () => {
    expect((await put(owner.token, 'optb', false)).statusCode).toBe(200);
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    const port = (t.app.server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${owner.token}`);
    const raw = await new Promise<string>((resolve, reject) => {
      ws.once('message', (data) => resolve(data.toString()));
      ws.once('error', reject);
    });
    ws.close();
    const hello = wsServerControlMessageSchema.parse(JSON.parse(raw));
    expect(hello.t).toBe('hello');
    if (hello.t !== 'hello') return;
    expect(hello.modulesOff).toEqual([{ orgId: owner.orgId, ids: ['optb'] }]);
    expect((await put(owner.token, 'optb', true)).statusCode).toBe(200);
  });
});

describe('module manifests', () => {
  it('validates a manifest and its id', () => {
    expect(readManifest('x1', undefined)).toEqual({ id: 'x1', optional: false, requires: [] });
    expect(readManifest('x1', { id: 'x1', optional: true })).toEqual({ id: 'x1', optional: true, requires: [] });
    expect(() => readManifest('x1', { id: 'other', optional: true })).toThrow(/must equal the directory name/);
    expect(() => readManifest('x1', { id: 'x1', optional: true, requires: ['x1'] })).toThrow(/cannot require itself/);
    expect(() => readManifest('x1', { id: 'x1' })).toThrow();
    expect(() => readManifest('x1', { id: 'x1', optional: true, settings: { HIVE_X: 'string' } })).toThrow(/zod schema/);
    expect(readManifest('x1', { id: 'x1', optional: true, settings: z.object({}) }).settings).toBeInstanceOf(z.ZodType);
  });

  it('every server module declares the manifest D86 lists', async () => {
    const dir = join(SERVER_SRC, 'modules');
    const names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'index.ts'))).map((d) => d.name);
    const optional: string[] = [];
    for (const name of names) {
      const mod = (await import(pathToFileURL(join(dir, name, 'index.ts')).href)) as { manifest?: unknown };
      expect(mod.manifest, `${name} exports a manifest`).toBeDefined();
      const manifest = readManifest(name, mod.manifest);
      for (const dep of manifest.requires) expect(names).toContain(dep);
      if (manifest.optional) optional.push(name);
    }
    expect(names).toEqual(expect.arrayContaining(['apps', 'chat', 'agents', 'runners', 'marketplace', 'files', 'dashboard', 'desktop', 'tasks']));
    expect(optional.sort()).toEqual([
      'a2a',
      'automations',
      'canvas',
      'integrations-github',
      'integrations-linear',
      'integrations-sentry',
      'knowledge',
      'tailscale',
      'team',
      'workflows',
      'workspace-tools',
    ]);
  });
});

describe('shared module checks', () => {
  it('treats every module as on when the modules service is absent', async () => {
    expect(await isModuleOn({ services: createServiceRegistry() }, 'org', 'team')).toBe(true);
  });

  it('builds the 404 module_off error with the module id', () => {
    expect(moduleOff('team')).toMatchObject({ status: 404, code: 'module_off', details: { module: 'team' } });
  });
});
