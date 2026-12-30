import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentDetailsSchema,
  agentRunDetailsSchema,
  type AgentApproval,
  type AgentRunDetails,
  type AuthTokenResponse,
  type Channel,
  type ChatService,
  type Id,
  type Message,
  type RunPlan,
} from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;
let bartek: AuthTokenResponse;
let orgId = '';

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();
const posted: string[] = [];
const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => Boolean(channels.get(id)?.members.includes(userId)),
  postMessage: async (input: { channelId: string; threadId?: string | null; body: string }) => {
    posted.push(input.body);
    return { id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null };
  },
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

function channel(members: string[]): Channel & { members: string[] } {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind: 'public',
    name: 'plan',
    topic: '',
    projectId: null,
    createdBy: members[0],
    createdAt: new Date().toISOString(),
    archivedAt: null,
    members,
  } as unknown as Channel & {
    members: string[];
  };
  channels.set(c.id, c);
  return c;
}

type Handle = { runId: string; done: Promise<{ status: string; result: string | null; error: string | null }> };
const runAgent = (agentId: Id, o: unknown) => (t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle> }).runAgent(agentId, o);

async function chatTurn(ch: Channel, agentId: Id, authorId: string, body: string, extra: Record<string, unknown> = {}): Promise<Handle> {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId: null,
    author: { kind: 'user', id: authorId },
    body,
    mentions: [],
    attachments: [],
    reactions: [],
    metadata: {},
    createdAt: new Date().toISOString(),
  } as unknown as Message;
  messages.set(m.id, m);
  return runAgent(agentId, { prompt: body, actingUserId: authorId, context: { channelId: ch.id, chatMessageId: m.id, transcript: body, ...extra } });
}

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`, ala.token)).body.run;
const plansOf = async (runId: string) => (await api<{ plans: RunPlan[] }>('GET', `/api/agents/runs/${runId}/plans`, ala.token)).body.plans;
const pendingPlan = (runId: string) =>
  waitUntil(async () => (await runOf(runId)).status === 'blocked' && (await plansOf(runId)).find((p) => p.status === 'pending'), { message: `run ${runId} parked on a plan` });
const planNotice = (channelId: string, planId: string) =>
  waitUntil(() => notices.some((n) => n.kind === 'approval' && n.link === `/chat/${channelId}?plan=${planId}`), { message: `the notice of plan ${planId}` });
const approvalsOf = async (runId: string) => (await t.db<AgentApproval[]>`SELECT id, status, tool FROM agent_approvals WHERE run_id = ${runId}`).map((a) => ({ status: a.status, tool: a.tool }));
const newAgent = async (body: Record<string, unknown>) =>
  (await api<{ agent: { id: Id; planFirst?: boolean } }>('POST', '/api/agents', ala.token, { name: `Planner ${crypto.randomUUID().slice(0, 4)}`, ...body })).body.agent;

const notices: { kind: string; link?: string; title: string }[] = [];

beforeAll(async () => {
  pluginsDir = await writeFakePlugins({ withoutPlanMode: ['nope'] });
  t = await createTestApp({ modules: ['agents', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t);
  t.services.provide('chat', fakeChat);
  t.bus.on('notification', ({ notification }) => void notices.push(notification));
  ala = await t.login('ala@plan.test', 'Ala');
  bartek = await t.login('bartek@plan.test', 'Bartek');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  notices.length = 0;
  posted.length = 0;
  fakeState().connected = true;
  fakeState().sessions.length = 0;
  fakeState().prompts.length = 0;
  fakeState().tried = [];
  delete fakeState().planVia;
  delete fakeState().planBash;
});

describe('plan-first runs', () => {
  it('stay read-only, wait on a plan card, revise on feedback, and only after approval run with normal permissions in the same session', async () => {
    const agent = await newAgent({ permissions: 'ask_first', planFirst: true });
    expect(agent.planFirst).toBe(true);
    const ch = channel([ala.user.id, bartek.user.id]);
    const run = await chatTurn(ch, agent.id, ala.user.id, 'plan fix the validation');

    const v1 = await pendingPlan(run.runId);
    await planNotice(ch.id, v1.id);
    expect(v1).toMatchObject({ version: 1, status: 'pending', source: 'exit_plan_mode', agentId: agent.id, actingUserId: ala.user.id });
    expect(v1.markdown).toContain('# Plan v1');
    expect(v1.chat).toMatchObject({ channelId: ch.id });
    const parked = await runOf(run.runId);
    expect(parked).toMatchObject({ status: 'blocked', planPhase: 'planning' });
    expect(agentRunDetailsSchema.safeParse(parked).success).toBe(true);

    expect(fakeState().sessions[0]).toMatchObject({ permissionMode: 'read_only' });
    expect(fakeState().prompts[0]).toContain('"Plan first" mode');
    expect(fakeState().tried).toEqual(['bash:false,post:refused']);
    expect(posted).toEqual([]);
    expect(await approvalsOf(run.runId)).toEqual([]);

    await expect(
      (t.services.agents as unknown as { steerRun(id: string, text: string, a: { id: string; name: string }): Promise<void> }).steerRun(run.runId, 'and this too', { id: ala.user.id, name: 'Ala' }),
    ).rejects.toMatchObject({ code: 'run_paused' });
    expect((await api('POST', `/api/agents/plans/${v1.id}/decide`, bartek.token, { action: 'approve', version: 1 })).status).toBe(404);
    const apiToken = await t.auth.createApiToken(ala.user.id, 'agent');
    expect((await api('POST', `/api/agents/plans/${v1.id}/decide`, apiToken.token, { action: 'approve', version: 1 })).status).toBe(403);

    const revise = await api<{ plan: RunPlan }>('POST', `/api/agents/plans/${v1.id}/decide`, ala.token, { action: 'revise', version: 1, feedback: 'Add tests' });
    expect(revise.status).toBe(200);
    expect(revise.body.plan).toMatchObject({ status: 'revision_requested', feedback: 'Add tests', decidedBy: { id: ala.user.id, name: 'Ala' } });
    const v2 = await pendingPlan(run.runId);
    expect(v2).toMatchObject({ version: 2, status: 'pending' });
    expect(fakeState().sessions[1]).toMatchObject({ permissionMode: 'read_only' });
    expect(fakeState().sessions[1]!.resumeSessionId).toMatch(/^fake-session-/);
    expect(fakeState().prompts[1]).toContain('Add tests');
    expect(fakeState().tried).toEqual(['bash:false,post:refused', 'bash:false,post:refused']);
    expect((await api('POST', `/api/agents/plans/${v2.id}/decide`, ala.token, { action: 'approve', version: 1 })).status).toBe(409);

    const approve = await api<{ plan: RunPlan }>('POST', `/api/agents/plans/${v2.id}/decide`, ala.token, { action: 'approve', version: 2 });
    expect(approve.status).toBe(200);
    expect(approve.body.plan).toMatchObject({ status: 'approved', version: 2, decidedBy: { id: ala.user.id } });
    expect(approve.body.plan.decidedAt).toBeTruthy();
    const asked = await waitUntil(async () => (await approvalsOf(run.runId)).find((a) => a.status === 'pending'));
    expect(asked.tool).toBe('Bash');
    expect(fakeState().sessions[2]).toMatchObject({ permissionMode: 'ask_first' });
    expect(fakeState().sessions[2]!.planMode).toBeUndefined();
    expect(fakeState().sessions[2]!.resumeSessionId).toBe(fakeState().sessions[1]!.resumeSessionId);
    const [pending] = await t.db<{ id: Id }[]>`SELECT id FROM agent_approvals WHERE run_id = ${run.runId} AND status = 'pending'`;
    expect((await api('POST', `/api/agents/approvals/${pending!.id}`, ala.token, { decision: 'approve' })).status).toBe(200);
    const post = await waitUntil(async () => (await t.db<{ id: Id }[]>`SELECT id FROM agent_approvals WHERE run_id = ${run.runId} AND status = 'pending' AND tool = 'mcp__hive__post_message'`)[0]);
    expect((await api('POST', `/api/agents/approvals/${post.id}`, ala.token, { decision: 'approve' })).status).toBe(200);
    const done = await run.done;
    expect(done).toMatchObject({ status: 'succeeded', result: 'Wykonano plan: bash:true,post:ok' });
    expect(posted).toEqual(['done']);
    expect((await runOf(run.runId)).planPhase).toBe('approved');

    const history = await plansOf(run.runId);
    expect(history.map((p) => [p.version, p.status])).toEqual([
      [1, 'revision_requested'],
      [2, 'approved'],
    ]);
    const audited = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${run.runId} AND action LIKE 'agent.plan.%' ORDER BY created_at`;
    expect(audited.map((a) => a.action)).toEqual(['agent.plan.revise', 'agent.plan.approve']);
  });

  it('shows the plan of a channel run only to people who may read the run (D66)', async () => {
    const agent = await newAgent({ permissions: 'full' });
    const ch = channel([ala.user.id, bartek.user.id]);
    const audiences: unknown[] = [];
    const off = t.bus.on('agent.plan.changed', (_payload, meta) => void audiences.push(meta.audience));
    const run = await chatTurn(ch, agent.id, ala.user.id, 'plan the change', { planFirst: true });
    const plan = await pendingPlan(run.runId);
    await planNotice(ch.id, plan.id);
    await t.bus.idle();
    off();
    const idsFor = async (token: string) => (await api<{ plans: RunPlan[] }>('GET', `/api/agents/plans/channel/${ch.id}`, token)).body.plans.map((p) => p.id);
    expect(await idsFor(ala.token)).toEqual([plan.id]);
    expect(await idsFor(bartek.token)).toEqual([]);
    expect(audiences).toEqual([[{ users: [ala.user.id] }]]);
    await t.db`INSERT INTO agent_run_shares (run_id, org_id, shared_by, shared_with_user_id) VALUES (${run.runId}, ${orgId}, ${ala.user.id}, ${bartek.user.id})`;
    expect(await idsFor(bartek.token)).toEqual([plan.id]);
    await api('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'reject', version: 1 });
    await run.done;
  });

  it('holds on every runtime path: the Hive5 tool submit_plan and an ExitPlanMode tool approval hand the plan over', async () => {
    const agent = await newAgent({ permissions: 'full' });
    for (const via of ['tool', 'exit'] as const) {
      fakeState().planVia = via;
      const run = await runAgent(agent.id, { prompt: 'plan check', actingUserId: ala.user.id, context: { planFirst: true } });
      const plan = await pendingPlan(run.runId);
      expect(plan.source).toBe(via === 'tool' ? 'submit_plan' : 'exit_plan_mode');
      expect(fakeState().tried?.at(-1)).toBe('bash:false,post:refused');
      expect((await api<{ plan: RunPlan }>('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'reject', version: 1, reason: 'Not now' })).body.plan).toMatchObject({
        status: 'rejected',
        feedback: 'Not now',
      });
      expect(await run.done).toMatchObject({ status: 'cancelled', error: 'Plan rejected: Not now' });
      expect(await approvalsOf(run.runId)).toEqual([]);
    }
    expect((await t.db`SELECT 1 FROM agent_approvals WHERE rule_id IS NOT NULL`).length).toBe(0);
  });

  it('a stop rule still asks a person while planning (stops → planning → rules → level)', async () => {
    const agent = await newAgent({ permissions: 'full' });
    fakeState().planBash = 'rm -rf build';
    const run = await runAgent(agent.id, { prompt: 'plan', actingUserId: ala.user.id, context: { planFirst: true } });
    const [stopped] = await waitUntil(async () => {
      const rows = await t.db<{ id: Id; status: string; stopRule: unknown }[]>`SELECT id, status, stop_rule FROM agent_approvals WHERE run_id = ${run.runId}`;
      return rows.length ? rows : null;
    });
    expect(stopped).toMatchObject({ status: 'pending' });
    expect(stopped!.stopRule).toBeTruthy();
    expect((await api('POST', `/api/agents/approvals/${stopped!.id}`, ala.token, { decision: 'reject' })).status).toBe(200);
    const plan = await pendingPlan(run.runId);
    expect(fakeState().tried?.at(-1)).toBe('bash:false,post:refused');
    await api('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'reject', version: 1 });
    expect((await run.done).status).toBe('cancelled');
  });

  it('cancelling a run that waits on its plan closes the card', async () => {
    const agent = await newAgent({ permissions: 'full' });
    const run = await runAgent(agent.id, { prompt: 'plan', actingUserId: ala.user.id, context: { planFirst: true } });
    const plan = await pendingPlan(run.runId);
    expect((await api('POST', `/api/agents/runs/${run.runId}/cancel`, ala.token)).status).toBeLessThan(300);
    expect((await run.done).status).toBe('cancelled');
    expect((await plansOf(run.runId))[0]).toMatchObject({ id: plan.id, status: 'cancelled' });
    expect((await api('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'approve', version: 1 })).body).toMatchObject({ error: { code: 'plan_not_waiting' } });
  });

  it('a waiting plan is a `plan` decision on the Dashboard and in the Inbox for the person behind the run (PLQ-438)', async () => {
    const agent = await newAgent({ permissions: 'full' });
    const ch = channel([ala.user.id, bartek.user.id]);
    const run = await chatTurn(ch, agent.id, ala.user.id, 'plan popraw stronę logowania', { planFirst: true });
    const plan = await pendingPlan(run.runId);

    type Dash = { decisions: { key: string; kind: string; title: string; detail?: string; link: string; from?: string; ref: Record<string, string> }[] };
    const mine = (await api<Dash>('GET', '/api/dashboard', ala.token)).body.decisions.find((d) => d.kind === 'plan' && d.ref['planId'] === plan.id);
    expect(mine).toMatchObject({
      key: `plan:${plan.id}`,
      title: `${plan.agentName}: plan to approve`,
      detail: plan.title,
      link: `/chat/${ch.id}`,
      from: plan.agentName,
      ref: { planId: plan.id, runId: run.runId, agentId: agent.id, version: '1' },
    });
    expect((await api<Dash>('GET', '/api/dashboard', bartek.token)).body.decisions.some((d) => d.kind === 'plan')).toBe(false);

    type Inbox = { items: { kind: string; needsAction: boolean; from: { kind: string; name: string } | null; reply: { kind: string; ref?: Record<string, string> }; tags: string[] }[] };
    expect((await api('PUT', '/api/me/features/inbox', ala.token, { enabled: true })).status).toBe(200);
    const inbox = await api<Inbox>('GET', '/api/dashboard/inbox', ala.token);
    expect(inbox.status).toBe(200);
    const item = inbox.body.items.find((i) => i.reply.kind === 'decision' && i.reply.ref?.['planId'] === plan.id);
    expect(item).toMatchObject({ kind: 'decision', needsAction: true, from: { kind: 'agent', name: plan.agentName }, reply: { ref: { decisionKind: 'plan', version: '1' } } });
    expect(item!.tags).toContain('agent_activity');

    await api('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'reject', version: 1 });
    await run.done;
    expect((await api<Dash>('GET', '/api/dashboard', ala.token)).body.decisions.some((d) => d.kind === 'plan')).toBe(false);
  });

  it('the conversation default makes its runs plan first; a run cannot switch a default off', async () => {
    const agent = await newAgent({ permissions: 'full' });
    const ch = channel([ala.user.id]);
    expect((await api('PUT', `/api/agents/plan-first/channels/${ch.id}`, bartek.token, { planFirst: true })).status).toBe(404);
    const set = await api<{ setting: { planFirst: boolean; updatedBy: { id: Id } } }>('PUT', `/api/agents/plan-first/channels/${ch.id}`, ala.token, { planFirst: true });
    expect(set.body.setting).toMatchObject({ planFirst: true, updatedBy: { id: ala.user.id } });
    const run = await chatTurn(ch, agent.id, ala.user.id, 'plan', { planFirst: false });
    await pendingPlan(run.runId);
    expect((await runOf(run.runId)).context.planFirst).toBe(true);
    await api('POST', `/api/agents/runs/${run.runId}/cancel`, ala.token);
    await run.done;

    await api('PUT', `/api/agents/plan-first/channels/${ch.id}`, ala.token, { planFirst: false });
    const plain = await chatTurn(ch, agent.id, ala.user.id, 'hi');
    expect((await plain.done).status).toBe('succeeded');
    expect((await runOf(plain.runId)).planPhase ?? null).toBeNull();
  });

  it('manual runs take the option; providers without a plan mode refuse it with a reason', async () => {
    const agent = await newAgent({ permissions: 'full' });
    const res = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, ala.token, { prompt: 'plan', planFirst: true });
    expect(res.status).toBe(201);
    expect(res.body.run).toMatchObject({ planPhase: 'planning' });
    const plan = await pendingPlan(res.body.run.id);
    await api('POST', `/api/agents/plans/${plan.id}/decide`, ala.token, { action: 'reject', version: 1 });

    const providers = (await api<{ providers: { id: string; planMode?: boolean }[] }>('GET', '/api/agents/providers', ala.token)).body.providers;
    expect(providers.find((p) => p.id === 'claude')?.planMode).toBe(true);
    expect(providers.find((p) => p.id === 'nope')?.planMode).toBe(false);

    const refused = await api<{ error: { code: string; message: string } }>('POST', '/api/agents', ala.token, { name: 'No plan', provider: 'nope', model: 'sonnet', planFirst: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({ code: 'plan_first_unsupported' });
    expect(refused.body.error.message).toContain('has no planning mode');
    const other = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'No plan', provider: 'nope', model: 'sonnet' })).body.agent;
    expect((await api('PATCH', `/api/agents/${other.id}`, ala.token, { planFirst: true })).status).toBe(400);
    const run = await api<{ error: { code: string } }>('POST', `/api/agents/${other.id}/runs`, ala.token, { prompt: 'x', planFirst: true });
    expect(run.body.error.code).toBe('plan_first_unsupported');

    const detail = await api<{ agent: unknown }>('GET', `/api/agents/${agent.id}`, ala.token);
    expect(agentDetailsSchema.safeParse(detail.body.agent).success).toBe(true);
  });
});
