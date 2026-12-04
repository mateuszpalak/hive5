import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { AuthTokenResponse, DeviceProviderLoginStartResponse, DevicesResponse, RegisterDeviceResponse, RunnerServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';

/**
 * PLQ-589 (D64 f1 4a, D60): the owner signs their own device in to Claude from Hive5. The server
 * only relays the sign-in URL (checked) and the pasted code (normalized) between the person and the
 * device; only the owner may start, finish or cancel; one login per device; older devices are refused.
 */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let other: AuthTokenResponse;

async function api<T = unknown>(method: string, url: string, token: string | null, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: token ? t.bearer(token) : {}, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const URL_OK = 'https://claude.ai/oauth/authorize?code=true&client_id=x&state=s3cr3t';

/** a fake device that answers the login messages the way hive5-core does */
class Dev {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  /** what the fake answers to `provider.login.start` (null = nothing) */
  url: string | null = URL_OK;
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as RunnerServerMessage;
      this.messages.push(msg);
      if (msg.t === 'provider.login.start' && this.url) this.send({ t: 'provider.login.url', loginId: msg.loginId, url: this.url, expiresAt: new Date(Date.now() + 600_000).toISOString() });
      if (msg.t === 'provider.login.complete') {
        this.send(
          msg.code === 'good-code#state'
            ? { t: 'provider.login.done', loginId: msg.loginId, ok: true }
            : { t: 'provider.login.done', loginId: msg.loginId, ok: false, code: 'refused', error: 'Claude rejected the code' },
        );
      }
      if (msg.t === 'provider.login.cancel') this.send({ t: 'provider.login.done', loginId: msg.loginId, ok: false, code: 'cancelled', error: 'The login was cancelled.' });
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.send({ t: 'hello', runnerVersion: '0.4.0', os: 'linux', protocol: 2, features: ['seq', 'resume', ...features] });
  }
  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }
  of<T extends RunnerServerMessage['t']>(type: T): Extract<RunnerServerMessage, { t: T }>[] {
    return this.messages.filter((m) => m.t === type) as Extract<RunnerServerMessage, { t: T }>[];
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

async function onlineDevice(token: string, features: string[], name = 'VPS'): Promise<{ id: string; dev: Dev }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', token, { name, os: 'linux' })).body;
  const dev = new Dev();
  await dev.connect(reg.token, features);
  await waitFor(async () => (await api<DevicesResponse>('GET', '/api/runners/devices', token)).body.devices.find((d) => d.id === reg.device.id && d.online && d.providerLogin !== null));
  return { id: reg.device.id, dev };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents', 'runners'] });
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('iga@example.com', 'Iga');
  other = await t.login('olek@example.com', 'Olek');
});

afterAll(async () => {
  await t?.close();
});

describe('provider login on a device (PLQ-589)', () => {
  it('relays the URL and the code; the device list says the device supports it', async () => {
    const { id, dev } = await onlineDevice(owner.token, ['provider_status', 'provider_login']);
    const listed = (await api<DevicesResponse>('GET', '/api/runners/devices', owner.token)).body.devices.find((d) => d.id === id);
    expect(listed?.providerLogin).toBe(true);

    const started = await api<DeviceProviderLoginStartResponse>('POST', `/api/runners/devices/${id}/provider-login`, owner.token, { provider: 'claude' });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ provider: 'claude', url: URL_OK });
    expect(dev.of('provider.login.start')).toEqual([{ t: 'provider.login.start', loginId: started.body.loginId, provider: 'claude' }]);

    // a code the person pasted is normalized before it goes to the device; a wrong one is refused there
    const loginUrl = `/api/runners/devices/${id}/provider-login/${started.body.loginId}`;
    const bad = await api<{ error: { message: string; details?: { reason?: string } } }>('POST', `${loginUrl}/complete`, owner.token, { code: 'wrong' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details?.reason).toBe('refused');
    // the device ended that login: the same id does not take a code any more
    const again = await api<{ error: { details?: { reason?: string } } }>('POST', `${loginUrl}/complete`, owner.token, { code: 'good-code#state' });
    expect(again.body.error.details?.reason).toBe('not_waiting');

    const second = (await api<DeviceProviderLoginStartResponse>('POST', `/api/runners/devices/${id}/provider-login`, owner.token, {})).body;
    const done = await api('POST', `/api/runners/devices/${id}/provider-login/${second.loginId}/complete`, owner.token, {
      code: 'https://platform.claude.com/oauth/code/callback?code=good-code&state=state',
    });
    expect(done.status).toBe(200);
    await waitFor(() => dev.of('provider.login.complete').length > 0);
    expect(dev.of('provider.login.complete').at(-1)).toEqual({ t: 'provider.login.complete', loginId: second.loginId, code: 'good-code#state' });
    await dev.close();
  });

  it('only the owner; one login per device; cancel; a foreign link is refused', async () => {
    const { id, dev } = await onlineDevice(other.token, ['provider_login'], 'Olek VPS');
    // the admin sees the device but cannot sign it in
    expect((await api('POST', `/api/runners/devices/${id}/provider-login`, owner.token, {})).status).toBe(403);

    const first = (await api<DeviceProviderLoginStartResponse>('POST', `/api/runners/devices/${id}/provider-login`, other.token, {})).body;
    const second = (await api<DeviceProviderLoginStartResponse>('POST', `/api/runners/devices/${id}/provider-login`, other.token, {})).body;
    // starting again cancels the first one on the device
    await waitFor(() => dev.of('provider.login.cancel').some((m) => m.loginId === first.loginId));
    expect(
      (await api<{ error: { details?: { reason?: string } } }>('POST', `/api/runners/devices/${id}/provider-login/${first.loginId}/complete`, other.token, { code: 'good-code#state' })).body.error
        .details?.reason,
    ).toBe('not_waiting');
    // nobody else completes or cancels it
    expect((await api('POST', `/api/runners/devices/${id}/provider-login/${second.loginId}/complete`, owner.token, { code: 'good-code#state' })).status).toBe(403);
    expect((await api('DELETE', `/api/runners/devices/${id}/provider-login/${second.loginId}`, owner.token)).status).toBe(403);
    expect((await api<{ cancelled: boolean }>('DELETE', `/api/runners/devices/${id}/provider-login/${second.loginId}`, other.token)).body).toEqual({ cancelled: true });
    await waitFor(() => dev.of('provider.login.cancel').some((m) => m.loginId === second.loginId));

    // a device that hands out a link to another site gets nothing opened
    dev.url = 'https://evil.example/claude.ai';
    const evil = await api<{ error: { details?: { reason?: string } } }>('POST', `/api/runners/devices/${id}/provider-login`, other.token, {});
    expect(evil.status).toBe(400);
    expect(evil.body.error.details?.reason).toBe('failed');
    // an empty code never reaches the device
    expect((await api('POST', `/api/runners/devices/${id}/provider-login/${second.loginId}/complete`, other.token, { code: '   ' })).status).toBe(400);
    await dev.close();
  });

  it('an older device says so; an offline one too; a disconnect ends the wait', async () => {
    const { id, dev } = await onlineDevice(other.token, ['provider_status'], 'Old VPS');
    expect((await api<DevicesResponse>('GET', '/api/runners/devices', other.token)).body.devices.find((d) => d.id === id)?.providerLogin).toBe(false);
    const old = await api<{ error: { details?: { reason?: string } } }>('POST', `/api/runners/devices/${id}/provider-login`, other.token, {});
    expect(old.status).toBe(400);
    expect(old.body.error.details?.reason).toBe('outdated');
    expect(dev.of('provider.login.start')).toHaveLength(0);
    await dev.close();
    await waitFor(async () => (await api<DevicesResponse>('GET', '/api/runners/devices', other.token)).body.devices.find((d) => d.id === id && !d.online));
    expect((await api<DevicesResponse>('GET', '/api/runners/devices', other.token)).body.devices.find((d) => d.id === id)?.providerLogin).toBeNull();
    expect((await api<{ error: { details?: { reason?: string } } }>('POST', `/api/runners/devices/${id}/provider-login`, other.token, {})).body.error.details?.reason).toBe('offline');

    // the device never answers with a URL and goes away: the request ends with `offline`
    const silent = await onlineDevice(other.token, ['provider_login'], 'Silent VPS');
    silent.dev.url = null;
    const pending = api<{ error: { details?: { reason?: string } } }>('POST', `/api/runners/devices/${silent.id}/provider-login`, other.token, {});
    await waitFor(() => silent.dev.of('provider.login.start').length > 0);
    await silent.dev.close();
    const res = await pending;
    expect(res.status).toBe(400);
    expect(res.body.error.details?.reason).toBe('offline');
  });
});
