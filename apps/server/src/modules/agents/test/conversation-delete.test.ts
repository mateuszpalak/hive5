import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, ChatConversationSummary, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails } from '../types.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-638 (D88): deleting a tab of an agent conversation. Only the person alone with agents in the
 * DM may; the tab's messages, attachments and the content of its runs go, the runs' usage and cost
 * stay (D11); a run still working blocks it. Messages and runs are fixture rows (no provider runs).
 */

let t: TestApp;
let ala: AuthTokenResponse;
let bob: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let agent: AgentDetails;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function dm(token: string, members: { kind: 'user' | 'agent'; id: Id }[]): Promise<Id> {
  const res = await api<{ channel: { id: Id } }>('POST', '/api/chat/dms', token, { members });
  expect(res.status).toBe(201);
  return res.body.channel.id;
}

async function newTab(token: string, channelId: Id): Promise<ChatConversationSummary> {
  const res = await api<{ conversation: ChatConversationSummary }>('POST', `/api/chat/channels/${channelId}/conversations`, token, { title: 'Secret plan' });
  expect(res.status).toBe(201);
  return res.body.conversation;
}

async function insertMessage(channelId: Id, conversationId: Id | null, authorId: Id, body: string, threadId: Id | null = null): Promise<Id> {
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO chat_messages (org_id, channel_id, author_kind, author_id, body, conversation_id, thread_id)
    VALUES (${orgId}, ${channelId}, 'user', ${authorId}, ${body}, ${conversationId}, ${threadId}) RETURNING id`;
  return row!.id;
}

async function insertRun(input: { channelId: Id; conversationId: Id | null; status?: string }): Promise<Id> {
  const status = input.status ?? 'succeeded';
  const context = {
    channelId: input.channelId,
    chatMessageId: crypto.randomUUID(),
    runTitle: 'Secret plan',
    transcript: 'the secret transcript',
    ...(input.conversationId ? { conversationId: input.conversationId, conversationKey: `chat:${input.channelId}:${input.conversationId}` } : {}),
  };
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, result, error, context, provider, runner, cwd, provider_session_id, finished_at)
    VALUES (${agent.id}, ${orgId}, ${ala.user.id}, ${status}, 'the secret prompt', 'the secret result', 'the secret error', ${t.db.json(context as never)}, 'claude',
      'server', '/tmp/secret', 'session-1', ${['succeeded', 'failed', 'cancelled'].includes(status) ? t.db`now()` : null})
    RETURNING id`;
  const runId = row!.id;
  await t.db`INSERT INTO agent_run_events (run_id, seq, type, data) VALUES (${runId}, 1, 'message', ${t.db.json({ text: 'the secret tool output' } as never)})`;
  await t.db`
    INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, detail, status)
    VALUES (${runId}, ${agent.id}, ${orgId}, ${ala.user.id}, 'tool', 'Run a secret command', 'secret detail', 'approved')`;
  await t.db`
    INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, model, input_tokens, output_tokens, cost_usd)
    VALUES (${runId}, ${agent.id}, ${orgId}, ${ala.user.id}, 1, 'claude', 'sonnet', 1200, 300, 0.042)`;
  return runId;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@conversation-delete.test', 'Ala');
  bob = await t.login('bob@conversation-delete.test', 'Bob');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', ala.token, { name: 'Planner', permissions: 'full' })).body.agent;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('PLQ-638: delete a conversation tab', () => {
  it('removes the messages, attachments and run content; usage and cost stay', async () => {
    const channelId = await dm(ala.token, [{ kind: 'agent', id: agent.id }]);
    const tab = await newTab(ala.token, channelId);
    const root = await insertMessage(channelId, tab.id, ala.user.id, 'the secret message');
    await insertMessage(channelId, null, ala.user.id, 'a reply in the thread', root);
    const [file] = await t.db<{ id: Id }[]>`
      INSERT INTO chat_attachments (org_id, uploaded_by, channel_id, message_id, name, mime_type, size, sha256, posted_at)
      VALUES (${orgId}, ${ala.user.id}, ${channelId}, ${root}, 'secret.txt', 'text/plain', 6, ${'a'.repeat(64)}, now()) RETURNING id`;
    const run = await insertRun({ channelId, conversationId: tab.id });
    // the main tab and its run are not touched
    const mainMessage = await insertMessage(channelId, null, ala.user.id, 'in the main tab');
    const mainRun = await insertRun({ channelId, conversationId: null });

    const res = await api('DELETE', `/api/chat/conversations/${tab.id}`, ala.token);
    expect(res.status).toBe(204);

    const list = await api<{ conversations: ChatConversationSummary[] }>('GET', `/api/chat/channels/${channelId}/conversations`, ala.token);
    expect(list.body.conversations.map((c) => c.id)).not.toContain(tab.id);
    expect((await t.db`SELECT 1 FROM chat_messages WHERE conversation_id = ${tab.id} OR id = ${root} OR thread_id = ${root}`).length).toBe(0);
    expect((await t.db`SELECT 1 FROM chat_attachments WHERE id = ${file!.id}`).length).toBe(0);
    expect((await api('GET', `/api/chat/messages/${mainMessage}`, ala.token)).status).toBe(200);

    const [erased] = await t.db<
      { prompt: string; result: string | null; error: string | null; cwd: string | null; providerSessionId: string | null; context: Record<string, unknown>; status: string }[]
    >`
      SELECT prompt, result, error, cwd, provider_session_id, context, status FROM agent_runs WHERE id = ${run}`;
    expect(erased).toMatchObject({ prompt: '', result: null, error: null, cwd: null, providerSessionId: null, status: 'succeeded' });
    expect(erased!.context).toEqual({ channelId, contentDeleted: true });
    expect((await t.db`SELECT 1 FROM agent_run_events WHERE run_id = ${run}`).length).toBe(0);
    expect((await t.db`SELECT 1 FROM agent_approvals WHERE run_id = ${run}`).length).toBe(0);
    const [usage] = await t.db<{ inputTokens: string; costUsd: string }[]>`SELECT input_tokens, cost_usd FROM agent_turn_usage WHERE run_id = ${run}`;
    expect(usage).toMatchObject({ inputTokens: '1200', costUsd: '0.042000' });

    const [kept] = await t.db<{ prompt: string; context: Record<string, unknown> }[]>`SELECT prompt, context FROM agent_runs WHERE id = ${mainRun}`;
    expect(kept!.prompt).toBe('the secret prompt');
    expect((await t.db`SELECT 1 FROM agent_run_events WHERE run_id = ${mainRun}`).length).toBe(1);

    const audit = await t.db<{ data: Record<string, unknown> }[]>`SELECT data FROM audit_log WHERE action = 'chat.conversation.delete' AND target = ${`conversation:${tab.id}`}`;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.data).toEqual({ channelId, messages: 2, attachments: 1, runs: 1 });
    expect(JSON.stringify(audit[0]!.data)).not.toContain('secret');

    // gone for good
    expect((await api('DELETE', `/api/chat/conversations/${tab.id}`, ala.token)).status).toBe(404);
  });

  it("refuses another person's conversation", async () => {
    const channelId = await dm(ala.token, [{ kind: 'agent', id: agent.id }]);
    const tab = await newTab(ala.token, channelId);
    const message = await insertMessage(channelId, tab.id, ala.user.id, 'mine');
    const res = await api('DELETE', `/api/chat/conversations/${tab.id}`, bob.token);
    expect([403, 404]).toContain(res.status);
    expect((await t.db`SELECT 1 FROM chat_messages WHERE id = ${message}`).length).toBe(1);
  });

  it('refuses a conversation with another person in it', async () => {
    const channelId = await dm(ala.token, [
      { kind: 'user', id: bob.user.id },
      { kind: 'agent', id: agent.id },
    ]);
    const tab = await newTab(ala.token, channelId);
    const message = await insertMessage(channelId, tab.id, ala.user.id, 'ours');
    const res = await api<{ error: { code: string } }>('DELETE', `/api/chat/conversations/${tab.id}`, ala.token);
    expect(res.status).toBe(403);
    expect((await t.db`SELECT 1 FROM chat_messages WHERE id = ${message}`).length).toBe(1);
    expect((await t.db`SELECT 1 FROM chat_conversations WHERE id = ${tab.id}`).length).toBe(1);
  });

  it('refuses while a run of the conversation is still working, and changes nothing', async () => {
    const channelId = await dm(ala.token, [{ kind: 'agent', id: agent.id }]);
    const tab = await newTab(ala.token, channelId);
    const message = await insertMessage(channelId, tab.id, ala.user.id, 'working on it');
    const done = await insertRun({ channelId, conversationId: tab.id });
    const running = await insertRun({ channelId, conversationId: tab.id, status: 'running' });
    const res = await api<{ code?: string; error?: { code: string } }>('DELETE', `/api/chat/conversations/${tab.id}`, ala.token);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('conversationRunActive');
    expect((await t.db`SELECT 1 FROM chat_messages WHERE id = ${message}`).length).toBe(1);
    const prompts = await t.db<{ prompt: string }[]>`SELECT prompt FROM agent_runs WHERE id IN (${done}, ${running})`;
    expect(prompts.map((p) => p.prompt)).toEqual(['the secret prompt', 'the secret prompt']);

    // once the run ends, the delete goes through
    await t.db`UPDATE agent_runs SET status = 'cancelled', finished_at = now() WHERE id = ${running}`;
    expect((await api('DELETE', `/api/chat/conversations/${tab.id}`, ala.token)).status).toBe(204);
  });
});
