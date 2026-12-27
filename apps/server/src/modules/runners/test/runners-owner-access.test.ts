import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AgentRunDetails, AuthTokenResponse, Id, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { disconnectDevicesWithoutActiveOwner } from '../owner-access.ts';
import { createRunnersRuntime } from '../runtime.ts';
import type { RunnersContext } from '../settings.ts';

const REVOKED = 4403;

let t: TestApp;
let url: string;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let firstOrg: Id;
let secondOrg: Id;
let pluginsDir: string;
let catalogDir: string;

async function api<T>(method: 'GET' | 'POST' | 'DELETE', path: string, as: AuthTokenResponse, orgId: Id, payload?: object): Promise<T> {
  const res = await t.app.inject({ method, url: path, headers: { ...t.bearer(as.token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return (res.body ? res.json() : undefined) as T;
}

interface Connected {
  ws: WebSocket;
  messages: RunnerServerMessage[];
  closed: () => number | null;
}

async function connect(token: string): Promise<Connected> {
  const messages: RunnerServerMessage[] = [];
  let code: number | null = null;
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
  ws.on('message', (raw) => messages.push(JSON.parse((raw as Buffer).toString()) as RunnerServerMessage));
  ws.on('close', (c) => (code = c));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features: ['seq', 'resume', 'approvals', 'steer'], activeRuns: [] }));
  await waitUntil(() => messages.some((m) => m.t === 'hello') || code !== null);
  return { ws, messages, closed: () => code };
}

const newDevice = (as: AuthTokenResponse, orgId: Id, name: string) => api<RegisterDeviceResponse>('POST', '/api/runners/devices', as, orgId, { name, os: 'linux' });
const isRevoked = async (id: Id) => (await t.db<{ revoked: boolean }[]>`SELECT revoked_at IS NOT NULL AS revoked FROM runner_devices WHERE id = ${id}`)[0]!.revoked;

async function memberOf(email: string): Promise<AuthTokenResponse> {
  const user = await t.login(email);
  await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${secondOrg}, ${user.user.id}, 'member')`;
  return user;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-runner-owner-catalog-'));
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const address = t.app.server.address();
  url = `ws://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/ws/runner`;
  owner = await t.login('ewa@example.com', 'Ewa');
  firstOrg = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  secondOrg = (await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Second', 'second') RETURNING id`)[0]!.id;
  member = await memberOf('adam@example.com');
  fakeState().connected = true;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('a device follows its owner out of the organization', () => {
  it('revokes the devices of a removed member, ends their run and keeps the other organization', async () => {
    const left = await newDevice(member, firstOrg, 'Left');
    const kept = await newDevice(member, secondOrg, 'Kept');
    const colleague = await newDevice(owner, firstOrg, 'Colleague');
    const [leftWs, keptWs, colleagueWs] = [await connect(left.token), await connect(kept.token), await connect(colleague.token)];
    const { agent } = await api<{ agent: AgentDetails }>('POST', '/api/agents', member, firstOrg, { name: 'Remote', runnerTarget: `device:${left.device.id}`, permissions: 'full' });
    const { run } = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, member, firstOrg, { prompt: 'Work' });
    await waitUntil(() => leftWs.messages.some((m) => m.t === 'run.start'));

    await api('DELETE', `/api/orgs/${firstOrg}/members/${member.user.id}`, owner, firstOrg);

    await waitUntil(() => leftWs.closed() !== null);
    expect(leftWs.closed()).toBe(REVOKED);
    await waitUntil(async () => (await t.db<{ status: string }[]>`SELECT status FROM agent_runs WHERE id = ${run.id}`)[0]!.status === 'failed');
    expect(await isRevoked(left.device.id)).toBe(true);
    expect((await t.db<{ data: object }[]>`SELECT data FROM audit_log WHERE action = 'runner.device.revoked' AND target = ${left.device.id}`)[0]!.data).toMatchObject({ reason: 'member_removed' });
    expect((await connect(left.token)).messages).toEqual([]);

    expect([keptWs.closed(), colleagueWs.closed()]).toEqual([null, null]);
    expect(await isRevoked(kept.device.id)).toBe(false);
    expect(await isRevoked(colleague.device.id)).toBe(false);
    keptWs.ws.close();
    colleagueWs.ws.close();
  });

  it('refuses the socket and new jobs while the owner is disabled', async () => {
    const disabled = await memberOf('disabled@example.com');
    const { device, token } = await newDevice(disabled, secondOrg, 'Disabled');
    const link = await connect(token);
    await t.db`UPDATE users SET disabled_at = now() WHERE id = ${disabled.user.id}`;

    const runner = t.services.runners.deviceRunner(device.id)!;
    await expect(runner.start({ runId: crypto.randomUUID() } as never, {} as never)).rejects.toThrow('no longer connected');
    await waitUntil(() => link.closed() !== null);
    expect(link.closed()).toBe(REVOKED);
    expect(link.messages.some((m) => m.t === 'run.start')).toBe(false);

    const again = await connect(token);
    await waitUntil(() => again.closed() !== null);
    expect(again.closed()).toBe(REVOKED);
    expect(again.messages).toEqual([]);
  });

  it('the periodic check disconnects only devices whose owner has no access', async () => {
    const disconnected: Id[] = [];
    const gone = await newDevice(owner, firstOrg, 'Gone');
    const fine = await newDevice(owner, firstOrg, 'Fine');
    await t.db`UPDATE runner_devices SET revoked_at = now() WHERE id = ${gone.device.id}`;
    const rt = createRunnersRuntime({ db: t.db, log: t.app.log, config: {}, settings: { resumeGraceMs: null }, auth: { requireOrgRole: () => async () => {} } } as unknown as RunnersContext);
    const hub = { onlineIds: () => [gone.device.id, fine.device.id], disconnect: (id: Id) => disconnected.push(id) };
    await disconnectDevicesWithoutActiveOwner({ ...rt, hub: hub as unknown as typeof rt.hub });
    rt.hub.close();
    expect(disconnected).toEqual([gone.device.id]);
  });

  it('the cleanup migration revokes only devices of people outside the organization and can run twice', async () => {
    const former = await memberOf('former@example.com');
    const stale = await newDevice(former, secondOrg, 'Stale');
    const current = await newDevice(owner, firstOrg, 'Current');
    await t.db`DELETE FROM org_members WHERE org_id = ${secondOrg} AND user_id = ${former.user.id}`;
    const sql = await readFile(new URL('../migrations/828_runners_revoke_devices_of_removed_members.sql', import.meta.url), 'utf8');
    await t.db.unsafe(sql);
    const revokedAt = () => t.db`SELECT revoked_at FROM runner_devices WHERE id = ${stale.device.id}`;
    const first = await revokedAt();
    expect(await isRevoked(stale.device.id)).toBe(true);
    expect(await isRevoked(current.device.id)).toBe(false);
    await t.db.unsafe(sql);
    expect(await revokedAt()).toEqual(first);
  });
});
