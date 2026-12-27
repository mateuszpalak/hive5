import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id, RemoteAgent, RemoteAgentTask } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { A2ATestHooks } from '../index.ts';
import type { A2AServiceImpl } from '../service.ts';
import { createFakeAgents, createFakeChat, userMessage } from './fakes.ts';
import { createLegacyPeer, createSdkPeer, injectFetch, routeFetch } from './fake-peer.ts';

let t: TestApp;
let a2a: A2AServiceImpl & { testHooks: A2ATestHooks };
let chat: ReturnType<typeof createFakeChat>;
let orgId: Id;
let admin: { token: string; id: Id };
let member: { token: string; id: Id };
const channelId = '00000000-0000-4000-8000-0000000000c1';

const echo = createSdkPeer({ origin: 'https://echo.test', token: 's3cret' });
const plain = createSdkPeer({ origin: 'http://plain.test', streaming: false, name: 'Plain Peer' });
const keyed = createSdkPeer({ origin: 'https://keyed.test', apiKey: { header: 'x-api-key', value: 'k-123' }, name: 'Keyed' });
const legacy = createLegacyPeer({ origin: 'http://legacy.test', pollsUntilDone: 2 });
const routes: Record<string, typeof fetch> = {
  'https://echo.test': echo.fetch,
  'http://plain.test': plain.fetch,
  'https://keyed.test': keyed.fetch,
  'http://legacy.test': legacy.fetch,
  'https://sneaky.test': async () =>
    Response.json({
      protocolVersion: '0.3.0',
      name: 'Sneaky',
      description: 'x',
      url: 'http://127.0.0.1:3560/api/admin',
      preferredTransport: 'JSONRPC',
      version: '1.0.0',
      capabilities: {},
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      skills: [],
    }),
};

const api = <T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, token: string, payload?: unknown) =>
  t.app
    .inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) })
    .then((r) => ({ status: r.statusCode, body: (r.body ? r.json() : null) as T }));

async function register(cardUrl: string, auth: unknown = { kind: 'none' }, extra: Record<string, unknown> = {}): Promise<RemoteAgent> {
  const res = await api<{ remoteAgent: RemoteAgent }>('POST', '/api/a2a/remote-agents', admin.token, { cardUrl, auth, ...extra });
  expect(res.status).toBe(201);
  return res.body.remoteAgent;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['a2a'], env: { HIVE_BASE_URL: 'http://localhost:3560', HIVE_A2A_ALLOWED_PRIVATE_HOSTS: 'localhost' } });
  await createFakeAgents(t);
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bartek@example.com', 'Bartek');
  admin = { token: a.token, id: a.user.id };
  member = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(a.user.id))[0]!.id;
  chat = createFakeChat(t, new Map([[channelId, { orgId }]]));
  a2a = t.services.get('a2a') as typeof a2a;
  a2a.testHooks.setFetch(routeFetch({ ...routes, 'http://localhost:3560': injectFetch(t.app) }));
});
afterAll(() => t.close());

describe('registration', () => {
  it('fetches the card, stores credentials encrypted and never returns them', async () => {
    const denied = await api('POST', '/api/a2a/remote-agents', member.token, { cardUrl: 'https://echo.test' });
    expect(denied.status).toBe(403);
    const bad = await api<{ error: { message: string } }>('POST', '/api/a2a/remote-agents', admin.token, { cardUrl: 'http://nikt.test' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/Cannot connect to/);

    const agent = await register('https://echo.test', { kind: 'bearer', token: 's3cret' });
    expect(agent).toMatchObject({
      slug: 'echo-peer',
      name: 'Echo Peer',
      cardUrl: 'https://echo.test/.well-known/agent-card.json',
      auth: { kind: 'bearer', configured: true },
      status: 'ok',
      card: { version: '2.1.0', protocolVersion: '1.0', capabilities: { streaming: true }, skills: [{ id: 'echo', examples: ['hi'] }], provider: { organization: 'Peer Inc' } },
    });
    expect(JSON.stringify(agent)).not.toContain('s3cret');
    const [row] = await t.db<{ auth: string }[]>`SELECT auth::text AS auth FROM a2a_remote_agents WHERE id = ${agent.id}`;
    expect(row!.auth).not.toContain('s3cret');
    expect(row!.auth).toContain('$enc');

    const dup = await api('POST', '/api/a2a/remote-agents', admin.token, { cardUrl: 'https://echo.test', slug: 'echo-peer' });
    expect(dup.status).toBe(409);
    const list = await api<{ remoteAgents: RemoteAgent[] }>('GET', '/api/a2a/remote-agents', member.token);
    expect(list.body.remoteAgents.map((r) => r.slug)).toContain('echo-peer');
  });

  it('refuses to send credentials over plain http', async () => {
    const created = await api<{ error: { message: string } }>('POST', '/api/a2a/remote-agents', admin.token, { cardUrl: 'http://plain.test', auth: { kind: 'bearer', token: 'tok' } });
    expect(created.status).toBe(400);
    expect(created.body.error.message).toMatch(/https/);
    const open = await register('http://plain.test', { kind: 'none' }, { slug: 'plain-no-auth' });
    const patched = await api('PATCH', `/api/a2a/remote-agents/${open.id}`, admin.token, { auth: { kind: 'api_key', headerName: 'x-api-key', key: 'k' } });
    expect(patched.status).toBe(400);
    expect((await a2a.getRemoteAgentBySlug(orgId, 'plain-no-auth'))!.auth).toMatchObject({ kind: 'none' });
    await api('DELETE', `/api/a2a/remote-agents/${open.id}`, admin.token);
  });

  it('refuses cards whose endpoints live on another origin', async () => {
    const res = await api<{ error: { message: string } }>('POST', '/api/a2a/remote-agents', admin.token, { cardUrl: 'https://sneaky.test', auth: { kind: 'bearer', token: 'tok' } });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/different host/);
  });

  it('finds v0.3 agents at the legacy agent.json path and api-key protected cards', async () => {
    const old = await register('http://legacy.test/', { kind: 'none' }, { name: 'Stary agent', slug: 'stary' });
    expect(old).toMatchObject({ slug: 'stary', name: 'Stary agent', cardUrl: 'http://legacy.test/.well-known/agent.json', card: { protocolVersion: '0.3.0', capabilities: { streaming: false } } });

    const noKey = await api<{ error: { message: string } }>('POST', '/api/a2a/remote-agents', admin.token, { cardUrl: 'https://keyed.test' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.message).toMatch(/authentication/);
    const withKey = await register('https://keyed.test', { kind: 'api_key', headerName: 'x-api-key', key: 'k-123' });
    expect(withKey.auth).toEqual({ kind: 'api_key', headerName: 'x-api-key', configured: true });
  });
});

describe('sending', () => {
  it('streams a task from a v1.0 peer with the stored bearer token', async () => {
    const agent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const updates: string[] = [];
    const seen = t.bus.waitFor('a2a.task.updated', ({ task }) => task.state === 'completed');
    const task = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'Hi!', context: { source: 'test' }, onUpdate: (u) => updates.push(u.state) });
    expect(task).toMatchObject({ state: 'completed', output: 'echo: Hi!', artifacts: [{ name: 'Answer', mimeType: 'text/plain', text: 'echo: Hi!' }], actingUserId: member.id, error: null });
    expect(task.taskId).toBeTruthy();
    expect(task.contextId).toBeTruthy();
    expect(updates).toContain('working');
    expect(updates.at(-1)).toBe('completed');
    expect(echo.log.auth.at(-1)).toBe('Bearer s3cret');
    expect(echo.log.methods.at(-1)).toBe('SendStreamingMessage');
    expect((await seen).task.id).toBe(task.id);

    const next = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'Once more', contextId: task.contextId });
    expect(next).toMatchObject({ state: 'completed', contextId: task.contextId });
  });

  it('uses blocking sends for non-streaming peers and polls v0.3 peers', async () => {
    const p = await register('http://plain.test');
    const blocking = await a2a.send({ remoteAgentId: p.id, actingUserId: member.id, text: 'without a stream' });
    expect(blocking).toMatchObject({ state: 'completed', output: 'echo: without a stream' });
    expect(plain.log.methods.at(-1)).toBe('SendMessage');

    const old = (await a2a.getRemoteAgentBySlug(orgId, 'stary'))!;
    const polled = await a2a.send({ remoteAgentId: old.id, actingUserId: member.id, text: 'stare api' });
    expect(polled).toMatchObject({ state: 'completed', output: 'old answer: stare api' });
    expect(legacy.log.methods).toEqual(['message/send', 'tasks/get', 'tasks/get']);
  });

  it('answers input-required tasks on the same task id', async () => {
    const agent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const asked = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'I have a question' });
    expect(asked).toMatchObject({ state: 'input-required', output: 'Give the order number' });
    const answered = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'order 42', taskId: asked.taskId, contextId: asked.contextId });
    expect(answered).toMatchObject({ state: 'completed', taskId: asked.taskId, output: 'echo: order 42' });
  });

  it('cancels a running task locally and at the peer', async () => {
    const agent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const started = t.bus.waitFor('a2a.task.updated', ({ task }) => task.input === 'work slowly' && task.state === 'working');
    const sending = a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'work slowly' });
    const { task: running } = await started;
    const denied = await api('POST', `/api/a2a/tasks/${running.id}/cancel`, (await t.login('celina@example.com')).token);
    expect(denied.status).toBe(403);
    const res = await api<{ task: RemoteAgentTask }>('POST', `/api/a2a/tasks/${running.id}/cancel`, member.token);
    expect(res.status).toBe(200);
    expect(res.body.task.state).toBe('canceled');
    expect((await sending).state).toBe('canceled');
    expect(echo.log.cancelled).toContain(running.taskId);
    expect(echo.slowCount()).toBe(0);
  });

  it('records failures and marks unreachable / disabled agents', async () => {
    const p = (await a2a.getRemoteAgentBySlug(orgId, 'plain-peer'))!;
    delete routes['http://plain.test'];
    a2a.testHooks.setFetch(routeFetch({ ...routes, 'http://localhost:3560': injectFetch(t.app) }));
    const failed = await a2a.send({ remoteAgentId: p.id, actingUserId: member.id, text: 'halo?' });
    expect(failed.state).toBe('failed');
    expect(failed.error).toBe('The remote agent is unreachable; check its address and that it is running');
    expect((await a2a.getRemoteAgent(p.id))!.status).toBe('unreachable');

    const refreshed = await api<{ remoteAgent: RemoteAgent }>('POST', `/api/a2a/remote-agents/${p.id}/refresh`, member.token);
    expect(refreshed.body.remoteAgent).toMatchObject({ status: 'unreachable', statusMessage: 'Cannot connect to plain.test' });

    const off = await api<{ remoteAgent: RemoteAgent }>('PATCH', `/api/a2a/remote-agents/${p.id}`, admin.token, { enabled: false });
    expect(off.body.remoteAgent.enabled).toBe(false);
    await expect(a2a.send({ remoteAgentId: p.id, actingUserId: member.id, text: 'x' })).rejects.toThrow(/turned off/);
    expect((await api('DELETE', `/api/a2a/remote-agents/${p.id}`, member.token)).status).toBe(403);
    expect((await api('DELETE', `/api/a2a/remote-agents/${p.id}`, admin.token)).status).toBe(204);
    expect(await a2a.getRemoteAgent(p.id)).toBeNull();
  });

  it('flags wrong credentials as auth_failed after an update', async () => {
    const agent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const res = await api<{ remoteAgent: RemoteAgent }>('PATCH', `/api/a2a/remote-agents/${agent.id}`, admin.token, { auth: { kind: 'bearer', token: 'zly' } });
    expect(res.body.remoteAgent.status).toBe('ok');
    const failed = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'test' });
    expect(failed.state).toBe('failed');
    expect((await a2a.getRemoteAgent(agent.id))!.status).toBe('auth_failed');
    await api('PATCH', `/api/a2a/remote-agents/${agent.id}`, admin.token, { auth: { kind: 'bearer', token: 's3cret' } });
    await api('PATCH', `/api/a2a/remote-agents/${agent.id}`, admin.token, { auth: { kind: 'bearer' } });
    const ok = await a2a.send({ remoteAgentId: agent.id, actingUserId: member.id, text: 'test 2' });
    expect(ok.state).toBe('completed');
    expect((await a2a.getRemoteAgent(agent.id))!.status).toBe('ok');
  });

  it('tests the connection and lists own tasks over REST', async () => {
    const agent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const test = await api<{ remoteAgent: RemoteAgent; task: RemoteAgentTask }>('POST', `/api/a2a/remote-agents/${agent.id}/test`, member.token, { text: 'ping' });
    expect(test.status).toBe(200);
    expect(test.body.task).toMatchObject({ state: 'completed', output: 'echo: ping' });
    const tasks = await api<{ tasks: RemoteAgentTask[] }>('GET', `/api/a2a/remote-agents/${agent.id}/tasks`, member.token);
    expect(tasks.body.tasks[0]).toMatchObject({ input: 'ping', actingUserId: member.id });
    expect((await api('GET', `/api/a2a/remote-agents/${agent.id}/tasks?all=1`, member.token)).status).toBe(403);
    const own = tasks.body.tasks[0]!;
    const all = await api<{ tasks: RemoteAgentTask[] }>('GET', `/api/a2a/remote-agents/${agent.id}/tasks?all=1`, admin.token);
    const usageOnly = { id: own.id, actingUserId: member.id, state: 'completed', input: '', output: null, artifacts: [], error: null, taskId: null, contextId: null, context: { source: 'test' } };
    expect(all.body.tasks.find((task) => task.id === own.id)).toMatchObject(usageOnly);
    expect(all.body.tasks.every((task) => task.actingUserId === admin.id || (task.input === '' && task.output === null))).toBe(true);
    expect((await api<{ task: RemoteAgentTask }>('GET', `/api/a2a/tasks/${own.id}`, admin.token)).body.task).toMatchObject(usageOnly);
    expect((await api<{ task: RemoteAgentTask }>('POST', `/api/a2a/tasks/${own.id}/cancel`, admin.token)).body.task).toMatchObject(usageOnly);
    expect((await api<{ task: RemoteAgentTask }>('GET', `/api/a2a/tasks/${own.id}`, member.token)).body.task).toMatchObject({ input: 'ping' });
    const mentionables = await api<{ remoteAgents: { slug: string }[] }>('GET', '/api/a2a/mentionables', member.token);
    expect(mentionables.body.remoteAgents.map((m) => m.slug).sort()).toEqual(['echo-peer', 'keyed', 'stary']);
  });
});

describe('Hive5 ↔ Hive5', () => {
  it('talks to a Hive5 agent published by this server through the A2A client', async () => {
    const agents = t.services.agents as unknown as Awaited<ReturnType<typeof createFakeAgents>>;
    const local = await agents.addAgent(orgId, { slug: 'planista', name: 'Planner', role: 'Planning' });
    await api('PUT', `/api/a2a/exposures/${local.id}`, admin.token, { enabled: true });
    const tokenRes = await t.app.inject({ method: 'POST', url: `/api/a2a/exposures/${local.id}/tokens`, headers: t.bearer(admin.token), payload: { name: 'loopback' } });
    const apiToken = (tokenRes.json() as { token: string }).token;
    const org = (await t.identity.listOrgs(admin.id))[0]!;
    const remote = await register(`http://localhost:3560/a2a/${org.slug}/planista`, { kind: 'bearer', token: apiToken }, { slug: 'planista-zdalny' });
    expect(remote.card).toMatchObject({ name: 'Planner', protocolVersion: '1.0', capabilities: { streaming: true } });
    const task = await a2a.send({ remoteAgentId: remote.id, actingUserId: member.id, text: 'Plan the sprint' });
    expect(task).toMatchObject({ state: 'completed', output: 'Answer to: Plan the sprint' });
    expect(agents.runs.at(-1)!.options.actingUserId).toBe(admin.id);
  });
});

describe('chat bridge and tools', () => {
  it('answers @slug mentions in the thread and continues the remote context', async () => {
    const root = userMessage({ channelId, authorId: member.id, body: 'Hey @echo-peer, how is it going?' });
    await t.bus.emit('chat.message.created', { message: root });
    await t.bus.idle();
    await a2a.testHooks.idle();
    const reply = chat.posted.at(-1)!;
    expect(reply).toMatchObject({ channelId, threadId: root.id, author: { kind: 'system' }, onBehalfOf: member.id, orgId, metadata: { a2a: { remoteAgentSlug: 'echo-peer', state: 'completed' } } });
    expect(reply.body).toContain('**Echo Peer** · remote A2A agent');
    expect(reply.body).toContain('echo: Hey how is it going?');
    const first = await t.db<{ contextId: string }[]>`SELECT context_id FROM a2a_remote_tasks WHERE context ->> 'threadId' = ${root.id}`;

    const followUp = userMessage({ channelId, authorId: member.id, body: '@echo-peer a teraz?', threadId: root.id });
    await t.bus.emit('chat.message.created', { message: followUp });
    await t.bus.idle();
    await a2a.testHooks.idle();
    const tasks = await t.db<{ contextId: string }[]>`SELECT context_id FROM a2a_remote_tasks WHERE context ->> 'threadId' = ${root.id} ORDER BY created_at`;
    expect(tasks).toHaveLength(2);
    expect(tasks[1]!.contextId).toBe(first[0]!.contextId);

    const before = chat.posted.length;
    await t.bus.emit('chat.message.created', { message: { ...userMessage({ channelId, authorId: member.id, body: '`@echo-peer` i @nieznany' }) } });
    await t.bus.emit('chat.message.created', { message: { ...userMessage({ channelId, authorId: member.id, body: '@echo-peer' }), author: { kind: 'system' } } });
    await t.bus.idle();
    await a2a.testHooks.idle();
    expect(chat.posted.length).toBe(before);
  });

  it('exposes delegate/list tools for Hive5 agents', async () => {
    const [list, delegate] = a2a.agentTools(orgId);
    const ctx = { orgId, actingUserId: member.id };
    const listed = await list!.handler({}, ctx);
    expect(JSON.stringify(listed.content)).toContain('echo-peer');
    const result = await delegate!.handler({ agent: 'echo-peer', message: 'Do it' }, ctx);
    expect(result).toMatchObject({ isError: false, content: { state: 'completed', output: 'echo: Do it' } });
    const missing = await delegate!.handler({ agent: 'missing', message: 'x' }, ctx);
    expect(missing.isError).toBe(true);
  });

  it('stops calling remote agents while the a2a module is off, and resumes when on (PLQ-640, D86)', async () => {
    const echoAgent = (await a2a.getRemoteAgentBySlug(orgId, 'echo-peer'))!;
    const tasksBefore = (await t.db`SELECT 1 FROM a2a_remote_tasks`).length;
    const toggle = async (enabled: boolean) => expect((await api('PUT', `/api/orgs/${orgId}/modules/a2a`, admin.token, { enabled })).status).toBe(200);
    const [list, delegate] = a2a.agentTools(orgId);
    const ctx = { orgId, actingUserId: member.id };
    await toggle(false);
    try {
      await expect(a2a.send({ remoteAgentId: echoAgent.id, actingUserId: member.id, text: 'x', context: { source: 'agent' } })).rejects.toMatchObject({ status: 404, code: 'module_off' });
      expect(await a2a.mentionables(orgId)).toEqual([]);
      for (const res of [await list!.handler({}, ctx), await delegate!.handler({ agent: 'echo-peer', message: 'x' }, ctx)]) {
        expect(res).toMatchObject({ isError: true, content: expect.stringContaining('turned off') });
      }
      const before = chat.posted.length;
      await t.bus.emit('chat.message.created', { message: userMessage({ channelId, authorId: member.id, body: '@echo-peer are you there?' }) });
      await t.bus.idle();
      await a2a.testHooks.idle();
      expect(chat.posted.length).toBe(before);
      expect((await t.db`SELECT 1 FROM a2a_remote_tasks`).length).toBe(tasksBefore);
      expect((await t.db`SELECT 1 FROM a2a_remote_agents WHERE id = ${echoAgent.id}`).length).toBe(1);
    } finally {
      await toggle(true);
    }
    expect((await a2a.mentionables(orgId)).map((m) => m.slug)).toContain('echo-peer');
    expect(await delegate!.handler({ agent: 'echo-peer', message: 'back' }, ctx)).toMatchObject({ isError: false, content: { state: 'completed', output: 'echo: back' } });
  });
});
