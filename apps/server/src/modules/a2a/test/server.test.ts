import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Message, Role, TaskState, type StreamResponse } from '@a2a-js/sdk';
import type { Agent, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { createRemoteClient, withHeaders } from '../client.ts';
import { userMessage } from '../mapping.ts';
import { markInterruptedTasks } from '../repo.ts';
import { createFakeAgents } from './fakes.ts';
import { injectFetch } from './fake-peer.ts';

/** Hive5 agents published as A2A servers: cards, auth, JSON-RPC v1.0 + v0.3, streaming, cancel. */
let t: TestApp;
let fakeAgents: Awaited<ReturnType<typeof createFakeAgents>>;
let orgId: Id;
let orgSlug: string;
let owner: { token: string; apiToken: string; id: Id };
let member: { token: string; apiToken: string; id: Id };
let reviewer: Agent;
let hidden: Agent;

const BASE = 'http://localhost:3560';

async function apiToken(token: string): Promise<string> {
  const res = await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: t.bearer(token), payload: { name: 'a2a' } });
  expect(res.statusCode).toBeLessThan(300);
  return (res.json() as { token: string }).token;
}

const rpc = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  t.app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/json', ...headers }, payload: JSON.stringify(body) });

beforeAll(async () => {
  t = await createTestApp({ modules: ['a2a'], env: { HIVE_BASE_URL: BASE } });
  fakeAgents = await createFakeAgents(t);
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bartek@example.com', 'Bartek');
  owner = { token: a.token, apiToken: await apiToken(a.token), id: a.user.id };
  member = { token: b.token, apiToken: await apiToken(b.token), id: b.user.id };
  const [org] = await t.identity.listOrgs(a.user.id);
  orgId = org!.id;
  orgSlug = org!.slug;
  reviewer = await fakeAgents.addAgent(orgId, { slug: 'code-reviewer', name: 'Code Reviewer', role: 'Code reviewer', description: 'Reviews PRs', skills: ['review-checklist'] });
  hidden = await fakeAgents.addAgent(orgId, { slug: 'secret', name: 'Secret' });
});
afterAll(() => t.close());

const endpoint = () => `/a2a/${orgSlug}/code-reviewer`;

describe('publishing', () => {
  it('lists org agents with card URLs; only admins publish', async () => {
    const list = await t.app.inject({ method: 'GET', url: '/api/a2a/exposures', headers: t.bearer(member.token) });
    expect(list.statusCode).toBe(200);
    const agents = (list.json() as { agents: { agentId: Id; published: boolean; cardUrl: string; skills: { id: string }[] }[] }).agents;
    const view = agents.find((x) => x.agentId === reviewer.id)!;
    expect(view.published).toBe(false);
    expect(view.cardUrl).toBe(`${BASE}/a2a/${orgSlug}/code-reviewer/.well-known/agent-card.json`);
    expect(view.skills.map((s) => s.id)).toEqual(['review-checklist']);

    const denied = await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${reviewer.id}`, headers: t.bearer(member.token), payload: { enabled: true } });
    expect(denied.statusCode).toBe(403);
    const ok = await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${reviewer.id}`, headers: t.bearer(owner.token), payload: { enabled: true } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ agent: { published: true, cardPublic: true } });
  });

  it('serves the v0.3 card by default and the v1.0 card for A2A-Version: 1.0', async () => {
    const legacy = await t.app.inject({ method: 'GET', url: `${endpoint()}/.well-known/agent-card.json` });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toMatchObject({
      protocolVersion: '0.3.0',
      name: 'Code Reviewer',
      description: 'Code reviewer: Reviews PRs',
      url: `${BASE}${endpoint()}`,
      preferredTransport: 'JSONRPC',
      capabilities: { streaming: true },
      securitySchemes: { hiveToken: { type: 'http', scheme: 'bearer' } },
      security: [{ hiveToken: [] }],
      skills: [{ id: 'review-checklist', name: 'Review checklist' }],
    });
    const v1 = await t.app.inject({ method: 'GET', url: `${endpoint()}/.well-known/agent-card.json`, headers: { 'a2a-version': '1.0' } });
    expect(v1.json()).toMatchObject({
      supportedInterfaces: [
        { url: `${BASE}${endpoint()}`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
        { url: `${BASE}${endpoint()}`, protocolBinding: 'JSONRPC', protocolVersion: '0.3' },
      ],
      securitySchemes: { hiveToken: { httpAuthSecurityScheme: { scheme: 'Bearer' } } },
      version: '1.4.0',
    });
    // not published → 404; unknown org → 404
    expect((await t.app.inject({ method: 'GET', url: `/a2a/${orgSlug}/secret/.well-known/agent-card.json` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: `/a2a/missing/code-reviewer/.well-known/agent-card.json` })).statusCode).toBe(404);
  });

  it('can hide the card behind a token and override advertised skills', async () => {
    await t.app.inject({
      method: 'PUT',
      url: `/api/a2a/exposures/${hidden.id}`,
      headers: t.bearer(owner.token),
      payload: { enabled: true, cardPublic: false, skills: [{ id: 'secrets', name: 'Secrets', description: 'Knows secrets', tags: ['x'] }] },
    });
    const url = `/a2a/${orgSlug}/secret/.well-known/agent-card.json`;
    const anon = await t.app.inject({ method: 'GET', url });
    expect(anon.statusCode).toBe(401);
    expect(anon.headers['www-authenticate']).toBe('Bearer');
    const authed = await t.app.inject({ method: 'GET', url, headers: t.bearer(member.apiToken) });
    expect(authed.statusCode).toBe(200);
    expect(authed.json()).toMatchObject({ skills: [{ id: 'secrets', name: 'Secrets' }] });
    const preview = await t.app.inject({ method: 'GET', url: `/api/a2a/exposures/${hidden.id}/card`, headers: t.bearer(member.token) });
    expect(preview.json()).toMatchObject({ card: { name: 'Secret' } });
  });
});

/**
 * The desktop app's webview (origin tauri://localhost) calls the server cross-origin with a bearer token.
 * Before CORS allowed PUT, the preflight failed and the toggle in Settings → A2A agents showed
 * "No connection to the Hive5 server".
 */
describe('publish toggle from the desktop app', () => {
  const ORIGIN = 'tauri://localhost';
  let agent: Agent;
  beforeAll(async () => {
    agent = await fakeAgents.addAgent(orgId, { slug: 'z-pulpitu', name: 'Z pulpitu' });
  });

  const put = (agentId: Id, token: string, payload: unknown) =>
    t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${agentId}`, headers: { ...t.bearer(token), origin: ORIGIN, 'x-hive-org': orgId }, payload: payload as object });

  it('passes the CORS preflight', async () => {
    const res = await t.app.inject({
      method: 'OPTIONS',
      url: `/api/a2a/exposures/${agent.id}`,
      headers: { origin: ORIGIN, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'accept,authorization,content-type,x-hive-org' },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(String(res.headers['access-control-allow-methods']).split(/,\s*/)).toContain('PUT');
    expect(String(res.headers['access-control-allow-headers'])).toContain('authorization');
  });

  it('publishes and unpublishes for an admin, with CORS headers on the response', async () => {
    const on = await put(agent.id, owner.token, { enabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(on.json()).toMatchObject({ agent: { agentId: agent.id, published: true } });
    expect((await t.app.inject({ method: 'GET', url: `/a2a/${orgSlug}/z-pulpitu/.well-known/agent-card.json` })).statusCode).toBe(200);

    const off = await put(agent.id, owner.token, { enabled: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ agent: { published: false } });
    expect((await t.app.inject({ method: 'GET', url: `/a2a/${orgSlug}/z-pulpitu/.well-known/agent-card.json` })).statusCode).toBe(404);
  });

  it('answers denials readably (the client can show the message instead of a network error)', async () => {
    const member403 = await put(agent.id, member.token, { enabled: true });
    expect(member403.statusCode).toBe(403);
    expect(member403.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(member403.json()).toMatchObject({ error: { code: 'forbidden' } });

    const invalid = await put(agent.id, owner.token, { enabled: 'yes' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.headers['access-control-allow-origin']).toBe(ORIGIN);

    const unknown = await put('00000000-0000-4000-8000-000000000000', owner.token, { enabled: true });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: { message: 'Agent not found' } });
  });

  it('refuses to publish an archived agent', async () => {
    const archived = await fakeAgents.addAgent(orgId, { slug: 'archiwalny', name: 'Archiwalny' });
    (archived as Agent & { archivedAt: string | null }).archivedAt = new Date().toISOString();
    const res = await put(archived.id, owner.token, { enabled: true });
    expect(res.statusCode).toBe(404);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect((await t.app.inject({ method: 'GET', url: `/a2a/${orgSlug}/archiwalny/.well-known/agent-card.json` })).statusCode).toBe(404);
  });
});

describe('JSON-RPC endpoint', () => {
  const legacySend = (text: string, extra: Record<string, unknown> = {}) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'message/send',
    params: { message: { kind: 'message', messageId: crypto.randomUUID(), role: 'user', parts: [{ kind: 'text', text }], ...extra } },
  });

  it('requires a personal API token of an org member', async () => {
    const none = await rpc(endpoint(), legacySend('hey'));
    expect(none.statusCode).toBe(401);
    expect(none.json()).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32040 } });
    const session = await rpc(endpoint(), legacySend('hey'), t.bearer(owner.token));
    expect(session.statusCode).toBe(401);

    const outsider = await t.login('ewa@example.com', 'Ewa');
    await t.db`DELETE FROM org_members WHERE user_id = ${outsider.user.id}`;
    const [other] = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Inna', 'inna') RETURNING id`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${other!.id}, ${outsider.user.id}, 'owner')`;
    const foreign = await rpc(endpoint(), legacySend('hey'), t.bearer(await apiToken(outsider.token)));
    expect(foreign.statusCode).toBe(403);
    expect(fakeAgents.runs).toHaveLength(0);
  });

  it('answers v0.3 message/send as the token owner and keeps tasks private', async () => {
    const res = await rpc(endpoint(), legacySend('Review PR #12'), t.bearer(member.apiToken));
    expect(res.statusCode).toBe(200);
    const result = (res.json() as { result: Record<string, unknown> }).result;
    expect(result).toMatchObject({
      kind: 'task',
      status: { state: 'completed', message: { role: 'agent', parts: [{ kind: 'text', text: 'Answer to: Review PR #12' }] } },
      artifacts: [{ name: 'Answer', parts: [{ kind: 'text', text: 'Answer to: Review PR #12' }] }],
    });
    const run = fakeAgents.runs.at(-1)!;
    expect(run.agentId).toBe(reviewer.id);
    expect(run.options.actingUserId).toBe(member.id);
    expect(run.options.context).toMatchObject({ workspace: 'none', conversationKey: `a2a:${result['contextId']}` });

    const get = await rpc(endpoint(), { jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { id: result['id'] } }, t.bearer(member.apiToken));
    expect(get.json()).toMatchObject({ result: { id: result['id'], status: { state: 'completed' } } });
    const stolen = await rpc(endpoint(), { jsonrpc: '2.0', id: 3, method: 'tasks/get', params: { id: result['id'] } }, t.bearer(owner.apiToken));
    expect(stolen.json()).toMatchObject({ error: { code: -32001 } });
    const [row] = await t.db`SELECT user_id, state, run_id FROM a2a_server_tasks WHERE id = ${result['id'] as string}`;
    expect(row).toMatchObject({ userId: member.id, state: 'completed' });
  });

  it('reports failed runs and malformed requests', async () => {
    const failed = await rpc(endpoint(), legacySend('breakit now'), t.bearer(member.apiToken));
    expect(failed.json()).toMatchObject({ result: { status: { state: 'failed', message: { parts: [{ text: expect.stringContaining('No connected Claude account') }] } } } });
    const parse = await t.app.inject({ method: 'POST', url: endpoint(), headers: { 'content-type': 'application/json', ...t.bearer(member.apiToken) }, payload: '{not json' });
    expect(parse.json()).toMatchObject({ error: { code: -32700 } });
    const unknown = await rpc(endpoint(), { jsonrpc: '2.0', id: 9, method: 'no/such', params: {} }, t.bearer(member.apiToken));
    expect(unknown.json()).toMatchObject({ id: 9, error: { code: -32601 } });
  });

  it('answers 404 for the org agents while the a2a module is off, and serves them again when on (PLQ-640, D86)', async () => {
    const card = () => t.app.inject({ method: 'GET', url: `${endpoint()}/.well-known/agent-card.json` });
    const runsBefore = fakeAgents.runs.length;
    const toggle = async (enabled: boolean) =>
      expect((await t.app.inject({ method: 'PUT', url: `/api/orgs/${orgId}/modules/a2a`, headers: t.bearer(owner.token), payload: { enabled } })).statusCode).toBe(200);
    await toggle(false);
    try {
      expect((await card()).statusCode).toBe(404);
      const send = await rpc(endpoint(), legacySend('while off'), t.bearer(member.apiToken));
      expect(send.statusCode).toBe(404);
      // the same answer as an unknown agent: a caller does not learn that the module is off
      expect(send.json()).toMatchObject({ error: { code: -32601, message: 'Published agent not found' } });
      expect(fakeAgents.runs.length).toBe(runsBefore);
      const api = await t.app.inject({ method: 'GET', url: '/api/a2a/exposures', headers: t.bearer(owner.token) });
      expect(api.statusCode).toBe(404);
      expect(api.json()).toMatchObject({ error: { code: 'module_off' } });
    } finally {
      await toggle(true);
    }
    expect((await card()).statusCode).toBe(200);
    expect((await rpc(endpoint(), legacySend('on again'), t.bearer(member.apiToken))).statusCode).toBe(200);
  });

  it('works with the SDK v1.0 client: blocking, streaming, follow-up in the same context, cancel', async () => {
    const card = (await t.app.inject({ method: 'GET', url: `${endpoint()}/.well-known/agent-card.json`, headers: { 'a2a-version': '1.0' } })).json() as Record<string, unknown>;
    const client = await createRemoteClient(card, withHeaders(injectFetch(t.app), { authorization: `Bearer ${member.apiToken}` }));
    expect(client.protocolVersion).toBe('1.0');
    const req = (text: string, extra: { contextId?: string; returnImmediately?: boolean } = {}) => ({
      tenant: '',
      message: userMessage({ text, contextId: extra.contextId ?? null }),
      configuration: extra.returnImmediately ? { acceptedOutputModes: [], taskPushNotificationConfig: undefined, returnImmediately: true } : undefined,
      metadata: undefined,
    });

    const first = await client.sendMessage(req('first'));
    expect('role' in first).toBe(false);
    const task = first as Exclude<typeof first, Message>;
    expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);

    const events: StreamResponse[] = [];
    for await (const ev of client.sendMessageStream(req('druga', { contextId: task.contextId }))) events.push(ev);
    expect(events.map((e) => e.payload?.$case)).toEqual(['task', 'statusUpdate', 'statusUpdate', 'artifactUpdate', 'statusUpdate']);
    const last = events.at(-1)!.payload;
    expect(last?.$case === 'statusUpdate' && last.value.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(fakeAgents.runs.at(-1)!.options.context).toMatchObject({ conversationKey: `a2a:${task.contextId}` });

    const pending = await client.sendMessage(req('work slowly', { returnImmediately: true }));
    const pendingTask = pending as Exclude<typeof pending, Message>;
    expect(pendingTask.status?.state).not.toBe(TaskState.TASK_STATE_COMPLETED);
    await new Promise((r) => setTimeout(r, 30));
    const cancelled = await client.cancelTask({ tenant: '', id: pendingTask.id, metadata: undefined });
    expect(cancelled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(fakeAgents.runs.at(-1)!.cancelled).toBe(true);
    const listed = await client.getTask({ tenant: '', id: pendingTask.id, historyLength: 0 });
    expect(listed.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(Role.ROLE_AGENT).toBe(2);
  });

  it('marks tasks interrupted by a restart as failed', async () => {
    const res = await rpc(
      endpoint(),
      { jsonrpc: '2.0', id: 5, method: 'SendMessage', params: { message: { messageId: 'r1', role: 'ROLE_USER', parts: [{ text: 'work slowly' }] }, configuration: { returnImmediately: true } } },
      { ...t.bearer(member.apiToken), 'a2a-version': '1.0' },
    );
    const id = (res.json() as { result: { task: { id: string } } }).result.task.id;
    await new Promise((r) => setTimeout(r, 30));
    expect(await markInterruptedTasks(t.db)).toMatchObject({ served: 1 });
    const get = await rpc(endpoint(), { jsonrpc: '2.0', id: 6, method: 'GetTask', params: { id } }, { ...t.bearer(member.apiToken), 'a2a-version': '1.0' });
    expect(get.json()).toMatchObject({ result: { id, status: { state: 'TASK_STATE_FAILED', message: { parts: [{ text: 'Interrupted by a Hive5 server restart' }] } } } });
    await fakeAgents.runs.at(-1)!.cancel?.();
  });

  it('stops serving when unpublished', async () => {
    await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${hidden.id}`, headers: t.bearer(owner.token), payload: { enabled: false } });
    const res = await rpc(`/a2a/${orgSlug}/secret`, legacySend('hey'), t.bearer(member.apiToken));
    expect(res.statusCode).toBe(404);
    const list = await t.app.inject({ method: 'GET', url: '/api/a2a/exposures', headers: t.bearer(member.token) });
    expect((list.json() as { agents: { agentId: Id; published: boolean; customSkills: unknown }[] }).agents.find((a) => a.agentId === hidden.id)).toMatchObject({
      published: false,
      customSkills: [{ id: 'secrets' }],
    });
  });
});
