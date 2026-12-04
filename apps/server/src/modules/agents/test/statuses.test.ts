import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, ChatService, Id } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { listOpenQuestions, openQuestionsText } from '../open-questions.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * F11 (agent status lines via `set_status`) and U5 (what other agents already asked a person:
 * `list_open_questions` + the run prompt), including the DM privacy rules.
 */

let t: TestApp;
let ala: AuthTokenResponse;
let bob: AuthTokenResponse;
let orgId: Id;
let pluginsDir: string;
let reviewer: AgentDetails;
let helper: AgentDetails;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAgent(token: string, name: string): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', token, { name, permissions: 'full' });
  expect(res.status).toBe(201);
  return res.body.agent;
}

async function runAndWait(token: string, agentId: string, prompt: string): Promise<AgentRunDetails> {
  const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, token, { prompt });
  expect(started.status).toBe(201);
  const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(started.body.run.id);
  await handle?.done;
  await t.bus.idle();
  return (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${started.body.run.id}`, token)).body.run;
}

const chat = () => t.services.optional('chat') as ChatService;

/** insert a chat message directly (no agent runner, no notifications) */
async function message(input: { channelId: Id; author: { kind: 'user' | 'agent'; id: Id }; body: string; mentions?: { kind: 'user'; id: Id }[]; metadata?: object; at?: Date }): Promise<Id> {
  const [row] = await t.db<{ id: Id }[]>`
    INSERT INTO chat_messages (org_id, channel_id, author_kind, author_id, body, mentions, metadata, created_at)
    VALUES (${orgId}, ${input.channelId}, ${input.author.kind}, ${input.author.id}, ${input.body}, ${t.db.json((input.mentions ?? []) as never)},
            ${t.db.json((input.metadata ?? {}) as never)}, ${input.at ?? new Date()})
    RETURNING id`;
  return row!.id;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@example.com', 'Ala Kowalska');
  bob = await t.login('bob@example.com', 'Bob Nowak');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  reviewer = await createAgent(ala.token, 'Reviewer');
  helper = await createAgent(ala.token, 'Helper');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

describe('F11: agent status line (set_status)', () => {
  it('lasts only while the run that set it runs, unless it has an expiry', async () => {
    const events: unknown[] = [];
    const audiences: unknown[] = [];
    const off = t.bus.on('agent.status_line.changed', (p, meta) => {
      events.push(p.statusLine);
      audiences.push(meta.audience);
    });

    const run = await runAndWait(ala.token, reviewer.id, 'tool:set_status {"emoji":"🔍","text":"Reviewing PR #42"}');
    expect(run.status).toBe('succeeded');
    // set during the run, cleared when it ended
    expect(events[0]).toMatchObject({ emoji: '🔍', text: 'Reviewing PR #42', expiresAt: null, runId: run.id });
    expect(events.at(-1)).toBeNull();
    // PLQ-607: set and cleared for the run's participants only, not the whole org
    expect(audiences.length).toBeGreaterThan(0);
    expect(audiences.every((a) => JSON.stringify(a) === JSON.stringify({ users: [ala.user.id] }))).toBe(true);
    let agent = (await api<{ agent: AgentDetails }>('GET', `/api/agents/${reviewer.id}`, ala.token)).body.agent;
    expect(agent.statusLine).toBeNull();

    // with an expiry it survives the end of the run
    await runAndWait(ala.token, reviewer.id, 'tool:set_status {"emoji":"⏳","text":"Waiting for CI","expiresInMinutes":30}');
    agent = (await api<{ agent: AgentDetails }>('GET', `/api/agents/${reviewer.id}`, ala.token)).body.agent;
    expect(agent.statusLine).toMatchObject({ emoji: '⏳', text: 'Waiting for CI' });
    expect(new Date(agent.statusLine!.expiresAt!).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
    // the agent list and the chat directory carry it too, for the run's participants only (PLQ-607):
    // bob did not start the run that set it
    type Dir = { agents: { id: string; statusLine?: { text: string } | null }[] };
    const list = (await api<{ agents: AgentDetails[] }>('GET', '/api/agents', ala.token)).body.agents;
    expect(list.find((a) => a.id === reviewer.id)?.statusLine?.text).toBe('Waiting for CI');
    const dir = (await api<Dir>('GET', '/api/chat/directory', ala.token)).body;
    expect(dir.agents.find((a) => a.id === reviewer.id)?.statusLine?.text).toBe('Waiting for CI');
    expect((await api<{ agents: AgentDetails[] }>('GET', '/api/agents', bob.token)).body.agents.find((a) => a.id === reviewer.id)?.statusLine ?? null).toBeNull();
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${reviewer.id}`, bob.token)).body.agent.statusLine ?? null).toBeNull();
    expect((await api<Dir>('GET', '/api/chat/directory', bob.token)).body.agents.find((a) => a.id === reviewer.id)?.statusLine ?? null).toBeNull();

    // an expired line reads as none
    await t.db`UPDATE agents SET line_expires_at = now() - interval '1 minute' WHERE id = ${reviewer.id}`;
    agent = (await api<{ agent: AgentDetails }>('GET', `/api/agents/${reviewer.id}`, ala.token)).body.agent;
    expect(agent.statusLine).toBeNull();

    // empty text and no emoji clears it; a non-emoji "emoji" is refused
    const bad = await runAndWait(ala.token, reviewer.id, 'tool:set_status {"emoji":"abc","text":"x"}');
    expect(bad).toMatchObject({ status: 'failed' });
    expect(bad.result).toContain('emoji');
    await runAndWait(ala.token, reviewer.id, 'tool:set_status {"emoji":"🛠️","text":"Fixing","expiresInMinutes":10}');
    await runAndWait(ala.token, reviewer.id, 'tool:set_status {"text":""}');
    expect(events.at(-1)).toBeNull();
    agent = (await api<{ agent: AgentDetails }>('GET', `/api/agents/${reviewer.id}`, ala.token)).body.agent;
    expect(agent.statusLine).toBeNull();
    off();
  });

  it('the run prompt suggests set_status', async () => {
    await runAndWait(ala.token, helper.id, 'hi');
    const prompt = fakeState().sessions.at(-1)!.systemPrompt!;
    expect(prompt).toContain('`set_status`');
    expect(
      fakeState()
        .sessions.at(-1)!
        .tools.map((x) => x.name),
    ).toEqual(expect.arrayContaining(['set_status', 'list_open_questions']));
  });
});

describe('U5: questions other agents already asked a person', () => {
  it('lists choice cards, messages and approvals, never from DMs the acting user cannot read', async () => {
    const channels = (await api<{ channels: { id: string; kind: string; isDefault: boolean }[] }>('GET', '/api/chat/channels', ala.token)).body.channels;
    const general = channels.find((c) => c.isDefault)!.id;
    const alaDm = (
      await chat().ensureDirectChannel({
        orgId,
        members: [
          { kind: 'user', id: ala.user.id },
          { kind: 'agent', id: helper.id },
        ],
        createdBy: ala.user.id,
      })
    ).channelId;
    const bobDm = (
      await chat().ensureDirectChannel({
        orgId,
        members: [
          { kind: 'user', id: bob.user.id },
          { kind: 'agent', id: helper.id },
        ],
        createdBy: bob.user.id,
      })
    ).channelId;
    const hour = 60 * 60_000;

    // public: a question to Ala (mention), answered by her
    const q1 = await message({
      channelId: general,
      author: { kind: 'agent', id: reviewer.id },
      body: 'Done. May I deploy version 2.1 to production?',
      mentions: [{ kind: 'user', id: ala.user.id }],
      at: new Date(Date.now() - 3 * hour),
    });
    await message({ channelId: general, author: { kind: 'user', id: ala.user.id }, body: 'Yes, but after 16:00', at: new Date(Date.now() - 2 * hour) });
    // Ala's DM with Helper: an open choice card and an open approval
    await message({
      channelId: alaDm,
      author: { kind: 'agent', id: helper.id },
      body: 'Which database do we choose?',
      metadata: {
        choices: {
          question: 'Which database do we choose?',
          options: [
            { key: 'A', label: 'SQLite' },
            { key: 'B', label: 'Postgres' },
          ],
          allowOther: true,
          multiple: false,
          agentId: helper.id,
          addressedTo: ala.user.id,
          expiresAt: null,
        },
      },
      at: new Date(Date.now() - hour),
    });
    const [run] = await t.db<{ id: Id }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider)
      VALUES (${helper.id}, ${orgId}, ${ala.user.id}, 'succeeded', 'x', ${t.db.json({ channelId: alaDm } as never)}, 'claude') RETURNING id`;
    await t.db`
      INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, status)
      VALUES (${run!.id}, ${helper.id}, ${orgId}, ${ala.user.id}, 'request', 'May I delete the branch release/1.9?', 'pending')`;
    // Bob's DM: a question about Ala's budget: Ala's runs must never see it (and its text is not hers)
    await message({ channelId: bobDm, author: { kind: 'agent', id: helper.id }, body: 'Ala asks about the budget; should I give her the amount?', metadata: { actingUserId: ala.user.id } });
    // old (8 days) and not addressed to Ala: out
    await message({
      channelId: general,
      author: { kind: 'agent', id: reviewer.id },
      body: 'Does anyone know the staging password?',
      mentions: [{ kind: 'user', id: ala.user.id }],
      at: new Date(Date.now() - 8 * 24 * hour),
    });
    await message({ channelId: general, author: { kind: 'agent', id: reviewer.id }, body: 'Bob, will you review the PR?', mentions: [{ kind: 'user', id: bob.user.id }] });

    // Ala herself, in her own DM with the agent: everything she can read
    const own = await listOpenQuestions(t, { orgId, personId: ala.user.id, viewerId: ala.user.id, runChannelId: alaDm });
    expect(own.map((q) => [q.kind, q.question, q.answered])).toEqual([
      ['approval', 'May I delete the branch release/1.9?', false],
      ['choice', 'Which database do we choose?', false],
      ['message', 'May I deploy version 2.1 to production?', true],
    ]);
    expect(own[2]).toMatchObject({ agentName: 'Reviewer', answer: 'Yes, but after 16:00', where: '#general', private: false });
    expect(own[0]).toMatchObject({ agentName: 'Helper', where: 'direct message', private: true });
    expect(JSON.stringify(own)).not.toContain('budget');

    // Ala's run in a public channel: her private questions stay out (others read along)
    const inPublic = await listOpenQuestions(t, { orgId, personId: ala.user.id, viewerId: ala.user.id, runChannelId: general });
    expect(inPublic.map((q) => q.question)).toEqual(['May I deploy version 2.1 to production?']);

    // Bob's run asking about Ala: only what Bob can read (the public channel)
    const asBob = await listOpenQuestions(t, { orgId, personId: ala.user.id, viewerId: bob.user.id, runChannelId: bobDm });
    expect(asBob.map((q) => q.question)).toEqual(['May I deploy version 2.1 to production?']);

    // an answered card shows the answer
    await t.db`UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,answer}', ${t.db.json({ userId: ala.user.id, keys: ['B'], answeredAt: new Date().toISOString() } as never)})
      WHERE channel_id = ${alaDm} AND metadata ? 'choices'`;
    const after = await listOpenQuestions(t, { orgId, personId: ala.user.id, viewerId: ala.user.id, runChannelId: alaDm });
    expect(after.find((q) => q.kind === 'choice')).toMatchObject({ answered: true, answer: 'B. Postgres' });
    expect(openQuestionsText(after, { selfAgentId: helper.id })).toContain('Helper (you)');

    // the run prompt of Ala's DM run carries the list; the tool answers on demand
    const lookup = await runAndWait(ala.token, helper.id, 'tool:list_open_questions {"person":"Bob Nowak"}');
    expect(lookup.status).toBe('succeeded');
    expect(lookup.result).toContain('Bob Nowak');
    // Bob was asked to review in public: Ala's run may see that
    expect(lookup.result).toContain('Bob, will you review the PR?');
    const session = fakeState().sessions.at(-1)!;
    expect(session.systemPrompt).toContain('What agents already asked: Ala Kowalska');
    expect(session.systemPrompt).toContain('May I delete the branch release/1.9?');
    expect(session.systemPrompt).not.toContain('budget');
    expect(q1).toBeTruthy();
  });
});
