import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, Device, DevicesResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { createCoreReleases, newerVersion } from '../releases.ts';

let t: TestApp;
let base: string;
let releases: Server;
let admin: AuthTokenResponse;
let member: AuthTokenResponse;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const deviceOf = async (id: string) => (await api<DevicesResponse>('GET', '/api/runners/devices', member.token)).body.devices.find((d) => d.id === id);

async function waitForDevice(id: string, fits: (d: Device) => boolean): Promise<Device> {
  return expect
    .poll(async () => deviceOf(id), { timeout: 5000 })
    .toSatisfy((d: Device | undefined) => d !== undefined && fits(d))
    .then(async () => (await deviceOf(id))!);
}

async function onlineRunner(features: string[], runnerVersion = '0.2.0') {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', member.token, { name: 'VPS', os: 'Linux' })).body;
  const asks: Extract<RunnerServerMessage, { t: 'runner.update' }>[] = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${reg.token}` } });
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as RunnerServerMessage;
    if (msg.t === 'runner.update') asks.push(msg);
  });
  await new Promise<void>((resolve, reject) => ws.once('open', () => resolve()).once('error', reject));
  const say = (msg: object) => ws.send(JSON.stringify(msg));
  say({ t: 'hello', runnerVersion, os: 'Linux', protocol: 2, features: ['seq', 'resume', ...features] });
  const device = await waitForDevice(reg.device.id, (d) => d.runnerVersion === runnerVersion && d.update?.newVersion !== undefined);
  return { id: device.id, asks, say, close: () => ws.close() };
}

beforeAll(async () => {
  releases = createServer((_req, res) => res.end('0.3.0-gabcdef0123\n'));
  await new Promise<void>((resolve) => releases.listen(0, '127.0.0.1', resolve));
  t = await createTestApp({ modules: ['runners'], env: { HIVE_RUNNER_RELEASE_URL: `http://127.0.0.1:${(releases.address() as AddressInfo).port}/LATEST` } });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
  admin = await t.login('nina@example.com', 'Nina');
  member = await t.login('piotr@example.com', 'Piotr');
});

afterAll(async () => {
  await t?.close();
  releases?.close();
});

describe('updating a runner from the app (PLQ-995)', () => {
  it('offers the newer release, forwards the request and shows what the runner reports', async () => {
    const r = await onlineRunner(['self_update']);
    expect((await waitForDevice(r.id, (d) => d.update?.newVersion === '0.3.0')).update).toEqual({ state: 'idle', release: null, error: null, newVersion: '0.3.0', supported: true, automatic: false });
    expect((await api('POST', `/api/runners/devices/${r.id}/update`, member.token, {})).status).toBe(202);
    await expect.poll(() => r.asks).toEqual([{ t: 'runner.update' }]);
    r.say({ t: 'device.update', state: 'waiting', release: null, error: null });
    await waitForDevice(r.id, (d) => d.update?.state === 'waiting');
    expect((await api('POST', `/api/runners/devices/${r.id}/update`, member.token, { cancel: true })).status).toBe(202);
    await expect.poll(() => r.asks.at(-1)).toEqual({ t: 'runner.update', cancel: true });
    r.say({ t: 'device.update', state: 'failed', release: '0.3.0-gabcdef0123', error: 'start' });
    expect((await waitForDevice(r.id, (d) => d.update?.state === 'failed')).update).toMatchObject({ error: 'start', release: '0.3.0-gabcdef0123' });
    r.close();
  });

  it('keeps "updating" while the runner restarts', async () => {
    const r = await onlineRunner(['self_update']);
    r.say({ t: 'device.update', state: 'updating', release: null, error: null });
    await waitForDevice(r.id, (d) => d.update?.state === 'updating');
    r.close();
    expect((await waitForDevice(r.id, (d) => !d.online)).update).toMatchObject({ state: 'updating', supported: null });
  });

  it('refuses everyone but the owner, admins included', async () => {
    const r = await onlineRunner(['self_update']);
    expect((await api('POST', `/api/runners/devices/${r.id}/update`, admin.token, {})).status).toBe(403);
    expect((await api('PATCH', `/api/runners/devices/${r.id}`, admin.token, { automaticUpdates: true })).status).toBe(403);
    expect(r.asks).toEqual([]);
    r.close();
  });

  it('refuses a runner without the update helper and an offline one', async () => {
    const r = await onlineRunner([]);
    expect((await deviceOf(r.id))!.update!.supported).toBe(false);
    const res = await api<{ error: { message: string } }>('POST', `/api/runners/devices/${r.id}/update`, member.token, {});
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/run the installer/);
    r.close();
    await waitForDevice(r.id, (d) => !d.online);
    expect((await api('POST', `/api/runners/devices/${r.id}/update`, member.token, {})).status).toBe(409);
  });

  it('starts by itself only after the owner switched it on, and not again after that release failed', async () => {
    const r = await onlineRunner(['self_update']);
    await waitForDevice(r.id, (d) => d.update?.newVersion === '0.3.0');
    expect(r.asks).toEqual([]);
    const on = () => api<{ device: Device }>('PATCH', `/api/runners/devices/${r.id}`, member.token, { automaticUpdates: true });
    expect((await on()).body.device.update!.automatic).toBe(true);
    await expect.poll(() => r.asks.length).toBe(1);
    r.say({ t: 'device.update', state: 'failed', release: '0.3.0-gabcdef0123', error: 'start' });
    await waitForDevice(r.id, (d) => d.update?.state === 'failed');
    await on();
    expect(r.asks.length).toBe(1);
    r.close();
  });

  it('does not start by itself on a runner that is up to date', async () => {
    const r = await onlineRunner(['self_update'], '0.3.0');
    await api('PATCH', `/api/runners/devices/${r.id}`, member.token, { automaticUpdates: true });
    expect((await deviceOf(r.id))!.update).toMatchObject({ newVersion: null, automatic: true });
    expect(r.asks).toEqual([]);
    r.close();
  });
});

describe('the newest hive5-core release', () => {
  const read = async (body: string, status = 200) => {
    const source = createCoreReleases({ url: 'https://releases.test/LATEST', log: { warn: () => undefined }, fetchImpl: async () => new Response(body, { status }) });
    await source.refresh();
    return source.newest();
  };

  it('reads the version from the release name and nothing else', async () => {
    expect(await read('0.3.0-gabc\n')).toBe('0.3.0');
    expect(await read('<html>')).toBeNull();
    expect(await read('0.3.0', 502)).toBeNull();
  });

  it('counts only a higher version as newer', () => {
    expect(newerVersion('0.3.0', '0.2.9')).toBe('0.3.0');
    expect(newerVersion('0.3.0', '0.3.0')).toBeNull();
    expect(newerVersion('0.3.0', '0.4.0')).toBeNull();
    expect(newerVersion('0.3.0', null)).toBeNull();
  });
});
