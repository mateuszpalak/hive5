import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { AddressInfo } from 'node:net';
import { API_CONTRACT_REVISION, SERVER_CAPABILITIES, serverHealthSchema, type Me, type TasksService, type WsServerMessage } from '@hive/contracts';
import { EventBus } from '../src/core/bus.ts';
import { createServiceRegistry } from '../src/core/services.ts';
import { ServiceUnavailableError } from '../src/core/errors.ts';
import { createTestApp, type TestApp } from './helpers.ts';

const task = (id: string) => ({ task: { id, orgId: 'o', projectId: 'p' } }) as unknown as { task: import('@hive/contracts').Task };

describe('EventBus (in-process)', () => {
  it('delivers typed events to listeners asynchronously and isolates failures', async () => {
    const bus = new EventBus();
    const seen: string[] = [];
    bus.on('task.created', () => {
      throw new Error('boom');
    });
    bus.on('task.created', ({ task }) => void seen.push(task.id));
    bus.onAny((type) => void seen.push(`any:${type}`));
    let release!: () => void;
    bus.on('task.created', () => new Promise<void>((r) => (release = r)));
    // a slow listener never blocks the emitter
    await expect(Promise.race([bus.emit('task.created', task('t1')).then(() => 'emitted'), new Promise((r) => setTimeout(() => r('blocked'), 200))])).resolves.toBe('emitted');
    release();
    await bus.idle();
    expect(seen).toEqual(['t1', 'any:task.created']);
  });

  it('supports unsubscribe, once and waitFor', async () => {
    const bus = new EventBus();
    const fn = vi.fn();
    const off = bus.on('task.deleted', fn);
    const once = vi.fn();
    bus.once('task.deleted', once);
    await bus.emit('task.deleted', { taskId: '1', projectId: 'p', boardId: 'b', orgId: 'o' });
    off();
    await bus.emit('task.deleted', { taskId: '2', projectId: 'p', boardId: 'b', orgId: 'o' });
    await bus.idle();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(once).toHaveBeenCalledTimes(1);

    const waiting = bus.waitFor('task.deleted', (p) => p.taskId === '4');
    await bus.emit('task.deleted', { taskId: '3', projectId: 'p', boardId: 'b', orgId: 'o' });
    await bus.emit('task.deleted', { taskId: '4', projectId: 'p', boardId: 'b', orgId: 'o' });
    await expect(waiting).resolves.toMatchObject({ taskId: '4' });
  });

  it('resolves audiences via registered resolvers and topics', async () => {
    const bus = new EventBus();
    bus.registerAudienceResolver('channel', async (id) => (id === 'c1' ? ['u1', 'u2'] : []));
    const res = await bus.resolveAudience([{ users: ['u3'] }, { channel: 'c1' }, { topic: 'workflow.run:1' }, { org: 'x' }]);
    expect([...res.userIds].sort()).toEqual(['u1', 'u2', 'u3']);
    expect(res.topics).toEqual(['workflow.run:1']);
  });

  it('sends frames to the transport only when an audience is given', async () => {
    const bus = new EventBus();
    const sendToUsers = vi.fn();
    const sendToTopic = vi.fn();
    bus.setTransport({ sendToUsers, sendToTopic });
    await bus.emit('task.created', task('a'));
    expect(sendToUsers).not.toHaveBeenCalled();
    await bus.emit('task.created', task('b'), { audience: [{ users: ['u1'] }, { topic: 'project:p' }] });
    expect(sendToUsers).toHaveBeenCalledWith(new Set(['u1']), expect.objectContaining({ t: 'event', type: 'task.created' }));
    expect(sendToTopic).toHaveBeenCalledWith('project:p', expect.objectContaining({ t: 'event' }));
  });

  it('authorizes topics by prefix and denies unknown prefixes', async () => {
    const bus = new EventBus();
    bus.registerTopicAuthorizer('workflow.run', (userId, topic) => userId === 'u1' && topic === 'workflow.run:1');
    expect(await bus.authorizeTopic('u1', 'workflow.run:1')).toBe(true);
    expect(await bus.authorizeTopic('u2', 'workflow.run:1')).toBe(false);
    expect(await bus.authorizeTopic('u1', 'secret:1')).toBe(false);
  });
});

describe('ServiceRegistry', () => {
  it('resolves services lazily and throws for missing ones', () => {
    const services = createServiceRegistry();
    expect(() => services.tasks).toThrow(ServiceUnavailableError);
    expect(services.optional('tasks')).toBeUndefined();
    const impl = { createTask: vi.fn(), updateTask: vi.fn(), getTask: vi.fn() } as unknown as TasksService;
    services.provide('tasks', impl);
    expect(services.tasks).toBe(impl);
    expect(services.has('tasks')).toBe(true);
    expect(() => services.provide('tasks', impl)).toThrow(/już zarejestrowany/);
  });
});

// ---------------------------------------------------------------------------------------------

class Client {
  messages: WsServerMessage[] = [];
  #waiters: { pred: (m: WsServerMessage) => boolean; resolve: (m: WsServerMessage) => void }[] = [];
  ws: WebSocket;
  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocket(url, { headers });
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as WsServerMessage;
      this.messages.push(msg);
      this.#waiters = this.#waiters.filter((w) => (w.pred(msg) ? (w.resolve(msg), false) : true));
    });
  }
  next<T extends WsServerMessage['t']>(t: T, pred: (m: Extract<WsServerMessage, { t: T }>) => boolean = () => true, timeoutMs = 3000) {
    const existing = this.messages.find((m) => m.t === t && pred(m as never));
    if (existing) {
      this.messages.splice(this.messages.indexOf(existing), 1);
      return Promise.resolve(existing as Extract<WsServerMessage, { t: T }>);
    }
    return new Promise<Extract<WsServerMessage, { t: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), timeoutMs);
      this.#waiters.push({
        pred: (m) => m.t === t && pred(m as never),
        resolve: (m) => {
          clearTimeout(timer);
          this.messages.splice(this.messages.indexOf(m), 1);
          resolve(m as never);
        },
      });
    });
  }
  send(msg: unknown) {
    const data = JSON.stringify(msg);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(data);
    else this.ws.once('open', () => this.ws.send(data));
  }
  close() {
    if (this.ws.readyState === WebSocket.CONNECTING) this.ws.once('open', () => this.ws.close());
    else this.ws.close();
  }
}

describe('WebSocket hub', () => {
  let t: TestApp;
  let base: string;
  let ala: { token: string; id: string };
  let jan: { token: string; id: string };
  let orgId: string;
  const clients: Client[] = [];
  const connect = (token: string, via: 'query' | 'header' = 'query') => {
    const c = via === 'query' ? new Client(`${base}/ws?token=${token}`) : new Client(`${base}/ws`, { authorization: `Bearer ${token}` });
    clients.push(c);
    return c;
  };

  beforeAll(async () => {
    t = await createTestApp();
    await t.app.listen({ host: '127.0.0.1', port: 0 });
    base = `ws://127.0.0.1:${(t.app.server.address() as AddressInfo).port}`;
    const a = await t.login('ala@example.com', 'Ala');
    const j = await t.login('jan@example.com', 'Jan');
    ala = { token: a.token, id: a.user.id };
    jan = { token: j.token, id: j.user.id };
    orgId = ((await t.app.inject({ url: '/api/me', headers: t.bearer(a.token) })).json() as Me).orgs[0]!.id;
    // stand-in for the chat module's channel resolver
    t.bus.registerAudienceResolver('channel', async (id) => (id === 'general' ? [ala.id, jan.id] : [ala.id]));
  });
  afterAll(async () => {
    for (const c of clients) c.close();
    await t.close();
  });

  it('announces the contract revision and capabilities in /api/health (PLQ-421)', async () => {
    const res = await t.app.inject({ url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const health = serverHealthSchema.parse(res.json());
    expect(health).toMatchObject({ ok: true, contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] });
    // PLQ-466: no support contact configured → the field is absent
    expect(health.support).toBeUndefined();
  });

  it('rejects unauthenticated connections with 4401', async () => {
    const ws = new WebSocket(`${base}/ws?token=hive_invalid`);
    const code = await new Promise<number>((resolve) => ws.on('close', (c) => resolve(c)));
    expect(code).toBe(4401);
  });

  it('greets, tracks presence and routes events by audience', async () => {
    const a = connect(ala.token, 'header');
    const hello = await a.next('hello');
    expect(hello).toMatchObject({ userId: ala.id, contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] });

    const j = connect(jan.token);
    const helloJ = await j.next('hello');
    expect(helloJ.online.map((o) => o.userId)).toContain(ala.id);
    await expect(a.next('presence', (m) => m.userId === jan.id)).resolves.toMatchObject({ status: 'online' });
    expect(t.hub.isOnline(jan.id)).toBe(true);

    j.send({ t: 'presence', status: 'away' });
    await expect(a.next('presence', (m) => m.userId === jan.id && m.status === 'away')).resolves.toBeTruthy();

    // org audience reaches both; users audience only the target
    await t.bus.emit('project.created', { project: { id: 'p1' } as never }, { audience: { org: orgId } });
    await expect(a.next('event', (m) => m.type === 'project.created')).resolves.toBeTruthy();
    await expect(j.next('event', (m) => m.type === 'project.created')).resolves.toBeTruthy();

    await t.bus.emit('user.settings.changed', { userId: jan.id, settings: {} }, { audience: { users: [jan.id] } });
    await expect(j.next('event', (m) => m.type === 'user.settings.changed')).resolves.toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(a.messages.some((m) => m.t === 'event' && m.type === 'user.settings.changed')).toBe(false);
  });

  it('authorizes topic subscriptions and delivers topic events', async () => {
    const a = connect(ala.token);
    await a.next('hello');
    a.send({ t: 'subscribe', topics: [`user:${ala.id}`, `user:${jan.id}`, `org:${orgId}`, 'nope:1'] });
    const sub = await a.next('subscribed');
    expect(sub.topics).toEqual([`user:${ala.id}`, `org:${orgId}`]);
    expect(sub.denied).toEqual([`user:${jan.id}`, 'nope:1']);

    await t.bus.emit('notification', { notification: { id: 'n1', kind: 'system', title: 'Hej', body: '', createdAt: '' } }, { audience: { topic: `org:${orgId}` } });
    await expect(a.next('event', (m) => m.type === 'notification')).resolves.toBeTruthy();
  });

  it('broadcasts typing to other channel members only', async () => {
    const a = connect(ala.token);
    const j = connect(jan.token);
    await a.next('hello');
    await j.next('hello');
    a.send({ t: 'typing', channelId: 'general' });
    await expect(j.next('typing', (m) => m.userId === ala.id)).resolves.toMatchObject({ channelId: 'general', threadId: null });
    // jan is not a member of "secret" → his typing there is ignored
    j.send({ t: 'typing', channelId: 'secret' });
    await new Promise((r) => setTimeout(r, 100));
    expect(a.messages.some((m) => m.t === 'typing' && m.channelId === 'secret')).toBe(false);
  });

  it('answers ping and reports bad messages', async () => {
    const a = connect(ala.token);
    a.send({ t: 'ping', id: '42' }); // sent before hello: buffered during auth
    await expect(a.next('pong')).resolves.toMatchObject({ id: '42' });
    a.send({ t: 'wat' });
    await expect(a.next('error')).resolves.toMatchObject({ code: 'bad_message' });
  });
});
