import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Message, Role, TaskState, type StreamResponse } from '@a2a-js/sdk';
import type { Agent, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { createRemoteClient, withHeaders } from '../client.ts';
import { userMessage } from '../mapping.ts';
import { markInterruptedTasks } from '../repo.ts';
import { createFakeAgents } from './fakes.ts';
import { injectFetch } from './fake-peer.ts';

let t: TestApp;
let fakeAgents: Awaited<ReturnType<typeof createFakeAgents>>;
let orgId: Id;
let orgSlug: string;
let owner: { token: string; a2aToken: string; id: Id };
let member: { token: string; a2aToken: string; id: Id };
let reviewer: Agent;
let hidden: Agent;

const BASE = 'http://localhost:3560';

async function a2aToken(token: string, agentId: Id, body: object = { name: 'partner' }): Promise<string> {
  const res = await t.app.inject({ method: 'POST', url: `/api/a2a/exposures/${agentId}/tokens`, headers: t.bearer(token), payload: body });
  expect(res.statusCode).toBe(201);
  return (res.json() as { token: string }).token;
}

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
  const [org] = await t.identity.listOrgs(a.user.id);
  orgId = org!.id;
  orgSlug = org!.slug;
  reviewer = await fakeAgents.addAgent(orgId, { slug: 'code-reviewer', name: 'Code Reviewer', role: 'Code reviewer', description: 'Reviews PRs', skills: ['review-checklist'] });
  hidden = await fakeAgents.addAgent(orgId, { slug: 'secret', name: 'Secret' });
  owner = { token: a.token, a2aToken: await a2aToken(a.token, reviewer.id), id: a.user.id };
  member = { token: b.token, a2aToken: await a2aToken(b.token, reviewer.id), id: b.user.id };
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
    const authed = await t.app.inject({ method: 'GET', url, headers: t.bearer(await a2aToken(member.token, hidden.id)) });
    expect(authed.statusCode).toBe(200);
    expect(authed.json()).toMatchObject({ skills: [{ id: 'secrets', name: 'Secrets' }] });
    const preview = await t.app.inject({ method: 'GET', url: `/api/a2a/exposures/${hidden.id}/card`, headers: t.bearer(member.token) });
    expect(preview.json()).toMatchObject({ card: { name: 'Secret' } });
  });
});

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

  it('an A2A token opens one agent and nothing else', async () => {
    const other = await fakeAgents.addAgent(orgId, { slug: 'other-agent', name: 'Other' });
    await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${other.id}`, headers: t.bearer(owner.token), payload: { enabled: true } });
    expect((await rpc(`/a2a/${orgSlug}/other-agent`, legacySend('hey'), t.bearer(member.a2aToken))).statusCode).toBe(401);
    for (const url of ['/api/me', '/api/a2a/exposures', '/api/me/tokens']) {
      expect((await t.app.inject({ method: 'GET', url, headers: t.bearer(member.a2aToken) })).statusCode).toBe(401);
    }
    await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${other.id}`, headers: t.bearer(owner.token), payload: { enabled: false } });
  });

  it('a general API token works only when it existed before the upgrade', async () => {
    const general = await apiToken(member.token);
    const send = () => rpc(endpoint(), { jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: 'none' } }, t.bearer(general));
    const refused = await send();
    expect(refused.statusCode).toBe(401);
    expect(refused.body).toContain('Create an A2A token');
    await t.db`INSERT INTO a2a_legacy_api_tokens (session_id) SELECT id FROM sessions WHERE user_id = ${member.id} AND client = 'api'`;
    expect((await send()).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'POST', url: `/api/a2a/exposures/${reviewer.id}/tokens`, headers: t.bearer(general), payload: { name: 'x' } })).statusCode).toBe(403);
    await t.db`UPDATE sessions SET revoked_at = now() WHERE user_id = ${member.id} AND client = 'api'`;
    expect((await send()).statusCode).toBe(401);
  });

  it('members see and revoke their own tokens, admins every token; removal from the org revokes them', async () => {
    const url = `/api/a2a/exposures/${reviewer.id}/tokens`;
    const tokensOf = async (token: string) => (await t.app.inject({ method: 'GET', url, headers: t.bearer(token) })).json() as { tokens: { id: Id; userId: Id; expiresAt: string }[] };
    const probe = (token: string) => rpc(endpoint(), { jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: 'none' } }, t.bearer(token)).then((r) => r.statusCode);
    const mine = (await tokensOf(member.token)).tokens;
    expect(new Set(mine.map((x) => x.userId))).toEqual(new Set([member.id]));
    const all = (await tokensOf(owner.token)).tokens;
    expect(new Set(all.map((x) => x.userId))).toEqual(new Set([member.id, owner.id]));
    expect(Date.parse(mine[0]!.expiresAt)).toBeLessThan(Date.now() + 91 * 86_400_000);
    expect(JSON.stringify(all)).not.toContain('hivea2a_');
    expect((await t.app.inject({ method: 'POST', url, headers: t.bearer(member.token), payload: { name: 'long', expiresInDays: 365 } })).statusCode).toBe(400);

    const ownersToken = all.find((x) => x.userId === owner.id)!;
    expect((await t.app.inject({ method: 'DELETE', url: `${url}/${ownersToken.id}`, headers: t.bearer(member.token) })).statusCode).toBe(404);
    const extra = await a2aToken(member.token, reviewer.id);
    expect(await probe(extra)).toBe(200);
    const extraId = (await tokensOf(member.token)).tokens.find((x) => !mine.some((m) => m.id === x.id))!.id;
    expect((await t.app.inject({ method: 'DELETE', url: `${url}/${extraId}`, headers: t.bearer(owner.token) })).statusCode).toBe(204);
    expect(await probe(extra)).toBe(401);

    const expired = await a2aToken(member.token, reviewer.id, { name: 'expired', expiresInDays: 1 });
    await t.db`UPDATE a2a_tokens SET expires_at = now() - interval '1 minute' WHERE name = 'expired'`;
    expect(await probe(expired)).toBe(401);

    const zoe = await t.login('zoe@example.com', 'Zoe');
    const zoes = await a2aToken(zoe.token, reviewer.id);
    expect(await probe(zoes)).toBe(200);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/orgs/${orgId}/members/${zoe.user.id}`, headers: t.bearer(owner.token) })).statusCode).toBe(200);
    await t.bus.idle();
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${orgId}, ${zoe.user.id}, 'member')`;
    expect(await probe(zoes)).toBe(401);
  });

  it('requires an A2A token of an org member', async () => {
    const none = await rpc(endpoint(), legacySend('hey'));
    expect(none.statusCode).toBe(401);
    expect(none.json()).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32040 } });
    const session = await rpc(endpoint(), legacySend('hey'), t.bearer(owner.token));
    expect(session.statusCode).toBe(401);

    const outsider = await t.login('ewa@example.com', 'Ewa');
    await t.db`DELETE FROM org_members WHERE user_id = ${outsider.user.id}`;
    const [other] = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Inna', 'inna') RETURNING id`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${other!.id}, ${outsider.user.id}, 'owner')`;
    const general = await apiToken(outsider.token);
    expect((await rpc(endpoint(), legacySend('hey'), t.bearer(general))).statusCode).toBe(401);
    const [session2] = await t.db<{ id: Id }[]>`SELECT id FROM sessions WHERE user_id = ${outsider.user.id} AND client = 'api'`;
    await t.db`INSERT INTO a2a_legacy_api_tokens (session_id) VALUES (${session2!.id})`;
    expect((await rpc(endpoint(), legacySend('hey'), t.bearer(general))).statusCode).toBe(403);
    expect(fakeAgents.runs).toHaveLength(0);
  });

  it('answers v0.3 message/send as the token owner and keeps tasks private', async () => {
    const res = await rpc(endpoint(), legacySend('Review PR #12'), t.bearer(member.a2aToken));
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

    const get = await rpc(endpoint(), { jsonrpc: '2.0', id: 2, method: 'tasks/get', params: { id: result['id'] } }, t.bearer(member.a2aToken));
    expect(get.json()).toMatchObject({ result: { id: result['id'], status: { state: 'completed' } } });
    const stolen = await rpc(endpoint(), { jsonrpc: '2.0', id: 3, method: 'tasks/get', params: { id: result['id'] } }, t.bearer(owner.a2aToken));
    expect(stolen.json()).toMatchObject({ error: { code: -32001 } });
    const [row] = await t.db`SELECT user_id, state, run_id FROM a2a_server_tasks WHERE id = ${result['id'] as string}`;
    expect(row).toMatchObject({ userId: member.id, state: 'completed' });
  });

  it('reports failed runs and malformed requests', async () => {
    const failed = await rpc(endpoint(), legacySend('breakit now'), t.bearer(member.a2aToken));
    expect(failed.json()).toMatchObject({ result: { status: { state: 'failed', message: { parts: [{ text: expect.stringContaining('No connected Claude account') }] } } } });
    const parse = await t.app.inject({ method: 'POST', url: endpoint(), headers: { 'content-type': 'application/json', ...t.bearer(member.a2aToken) }, payload: '{not json' });
    expect(parse.json()).toMatchObject({ error: { code: -32700 } });
    const unknown = await rpc(endpoint(), { jsonrpc: '2.0', id: 9, method: 'no/such', params: {} }, t.bearer(member.a2aToken));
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
      const send = await rpc(endpoint(), legacySend('while off'), t.bearer(member.a2aToken));
      expect(send.statusCode).toBe(404);
      expect(send.json()).toMatchObject({ error: { code: -32601, message: 'Published agent not found' } });
      expect(fakeAgents.runs.length).toBe(runsBefore);
      const api = await t.app.inject({ method: 'GET', url: '/api/a2a/exposures', headers: t.bearer(owner.token) });
      expect(api.statusCode).toBe(404);
      expect(api.json()).toMatchObject({ error: { code: 'module_off' } });
    } finally {
      await toggle(true);
    }
    expect((await card()).statusCode).toBe(200);
    expect((await rpc(endpoint(), legacySend('on again'), t.bearer(member.a2aToken))).statusCode).toBe(200);
  });

  it('works with the SDK v1.0 client: blocking, streaming, follow-up in the same context, cancel', async () => {
    const card = (await t.app.inject({ method: 'GET', url: `${endpoint()}/.well-known/agent-card.json`, headers: { 'a2a-version': '1.0' } })).json() as Record<string, unknown>;
    const client = await createRemoteClient(card, withHeaders(injectFetch(t.app), { authorization: `Bearer ${member.a2aToken}` }));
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
      { ...t.bearer(member.a2aToken), 'a2a-version': '1.0' },
    );
    const id = (res.json() as { result: { task: { id: string } } }).result.task.id;
    await new Promise((r) => setTimeout(r, 30));
    expect(await markInterruptedTasks(t.db)).toMatchObject({ served: 1 });
    const get = await rpc(endpoint(), { jsonrpc: '2.0', id: 6, method: 'GetTask', params: { id } }, { ...t.bearer(member.a2aToken), 'a2a-version': '1.0' });
    expect(get.json()).toMatchObject({ result: { id, status: { state: 'TASK_STATE_FAILED', message: { parts: [{ text: 'Interrupted by a Hive5 server restart' }] } } } });
    await fakeAgents.runs.at(-1)!.cancel?.();
  });

  it('stops serving when unpublished', async () => {
    await t.app.inject({ method: 'PUT', url: `/api/a2a/exposures/${hidden.id}`, headers: t.bearer(owner.token), payload: { enabled: false } });
    const res = await rpc(`/a2a/${orgSlug}/secret`, legacySend('hey'), t.bearer(member.a2aToken));
    expect(res.statusCode).toBe(404);
    const list = await t.app.inject({ method: 'GET', url: '/api/a2a/exposures', headers: t.bearer(member.token) });
    expect((list.json() as { agents: { agentId: Id; published: boolean; customSkills: unknown }[] }).agents.find((a) => a.agentId === hidden.id)).toMatchObject({
      published: false,
      customSkills: [{ id: 'secrets' }],
    });
  });
});
