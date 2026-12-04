import { rm } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_BUDGET, TOOL_APPROVAL_REFUSE_AFTER_MS, type ApproveAndFinishResponse, type AuthTokenResponse, type Id, type RunToolRefusalsResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { ApprovalCenter, approvalClock } from '../approvals.ts';
import type { AgentApproval, AgentRunDetails } from '../types.ts';

/**
 * PLQ-561 part 8 (D57 answer c): "refuse after 15 minutes and continue" for tool approvals and
 * "Approve and finish". Time is a fake clock: the refusal timers are captured and fired by hand.
 */

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse; // first user: org owner (admin)
let bartek: AuthTokenResponse; // member
let cezary: AuthTokenResponse; // member
let askingAgent = '';
let fullAgent = '';

// ---- fake clock ------------------------------------------------------------------------------

interface Timer {
  ms: number;
  fn: () => void;
  cleared: boolean;
}
let timers: Timer[] = [];
const realClock = { now: approvalClock.now, schedule: approvalClock.schedule };
const live = () => timers.filter((x) => !x.cleared);
/** fire every pending refusal timer (the 15 minutes pass) and let the effects settle */
async function pass15Minutes(): Promise<void> {
  for (const timer of live()) {
    timer.cleared = true;
    timer.fn();
  }
  await new Promise((r) => setTimeout(r, 50));
  await t.bus.idle();
}

// ---- helpers ---------------------------------------------------------------------------------

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type Handle = { runId: string; done: Promise<{ status: string; result: string | null }> };
const handleOf = (runId: string) => (t.services.agents as unknown as { getHandle(id: string): Handle | null }).getHandle(runId)!;
const runAgent = (agentId: Id, o: Record<string, unknown>) => (t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle> }).runAgent(agentId, o);

const bash = (command: string) => ({ tool: 'Bash', input: { command }, title: `Run command: ${command}` });
const longFlow = (over: Record<string, unknown> = {}) => ({ mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, planFirstAtStart: false, ...over });

async function start(token: string, agentId: Id, calls: unknown[], flow?: Record<string, unknown>): Promise<Id> {
  const res = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agentId}/runs`, token, { prompt: `calls:${JSON.stringify(calls)}`, ...(flow ? { longFlow: flow } : {}) });
  expect(res.status).toBe(201);
  return res.body.run.id;
}

async function asked(runId: Id): Promise<AgentApproval> {
  for (let i = 0; i < 750; i++) {
    const [row] = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending' ORDER BY created_at LIMIT 1`;
    if (row) {
      await t.bus.idle();
      return row;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`run ${runId} did not ask`);
}

async function results(runId: Id): Promise<boolean[]> {
  const done = await handleOf(runId).done;
  await t.bus.idle();
  return JSON.parse(done.result ?? '[]') as boolean[];
}

const decide = (token: string, id: Id, decision: 'approve' | 'reject') => api<{ approval: AgentApproval }>('POST', `/api/agents/approvals/${id}`, token, { decision });
const refusals = async (runId: Id, token = bartek.token) => (await api<RunToolRefusalsResponse>('GET', `/api/agents/runs/${runId}/tool-refusals`, token)).body.refusals;
const finish = (token: string, refusalId: Id, requestId: string) =>
  api<ApproveAndFinishResponse & { error?: { code: string; key?: string } }>('POST', `/api/agents/tool-refusals/${refusalId}/finish`, token, { requestId });
const thinking = async (runId: Id) =>
  (await t.db<{ data: { type: string; text?: string } }[]>`SELECT data FROM agent_run_events WHERE run_id = ${runId} ORDER BY seq`)
    .filter((e) => e.data.type === 'thinking')
    .map((e) => e.data.text ?? '');

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@rac.test', 'Ala');
  bartek = await t.login('bartek@rac.test', 'Bartek');
  cezary = await t.login('cezary@rac.test', 'Cezary');
  askingAgent = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Asker', permissions: 'ask_first' })).body.agent.id;
  fullAgent = (await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Pusher', permissions: 'full' })).body.agent.id;
});

afterAll(async () => {
  approvalClock.now = realClock.now;
  approvalClock.schedule = realClock.schedule;
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  timers = [];
  approvalClock.schedule = (ms, fn) => {
    const timer: Timer = { ms, fn, cleared: false };
    timers.push(timer);
    return () => void (timer.cleared = true);
  };
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

afterEach(() => {
  approvalClock.schedule = realClock.schedule;
});

describe('refuse after 15 minutes and continue (PLQ-561 part 8)', { timeout: 30_000 }, () => {
  it('an unanswered tool approval is refused after 15 minutes, recorded and reported; the run goes on', async () => {
    const runId = await start(bartek.token, askingAgent, [bash('npm install left-pad'), bash('ls')], longFlow({ toolApprovalPolicy: 'refuse_after_15m' }));
    const first = await asked(runId);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.ms).toBeGreaterThan(TOOL_APPROVAL_REFUSE_AFTER_MS - 5_000);
    expect(live()[0]!.ms).toBeLessThanOrEqual(TOOL_APPROVAL_REFUSE_AFTER_MS);
    await pass15Minutes();
    // the second call is asked again (a new timer); a person answers it in time
    const second = await asked(runId);
    expect(second.id).not.toBe(first.id);
    expect((await decide(bartek.token, second.id, 'approve')).status).toBe(200);
    expect(await results(runId)).toEqual([false, true]);

    // the refused approval: rejected, decided by nobody (never an approval, D5)
    const [row] = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE id = ${first.id}`;
    expect(row).toMatchObject({ status: 'rejected', decidedBy: null });
    expect(row!.comment).toContain('nobody answered within 15 minutes');
    // the record the person sees, with "Approve and finish" still open
    const list = await refusals(runId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ approvalId: first.id, principalId: bartek.user.id, tool: 'Bash', title: 'Run command: npm install left-pad', finish: null });
    // the transcript says so, and the person got a notification
    expect((await thinking(runId)).some((text) => text.includes('Nobody approved "Run command: npm install left-pad"'))).toBe(true);
    // D11-style visibility: another member who may read the run sees the record, a person answering is still the asked one
    expect((await decide(bartek.token, first.id, 'approve')).status).toBe(400);
  });

  it('the agent is told nobody was available (the refusal message, not "the user refused")', async () => {
    const center = new ApprovalCenter(t.db, t.bus);
    const runId = await start(bartek.token, askingAgent, [bash('true')]);
    const pending = await asked(runId);
    let refused: AgentApproval | null = null;
    const outcome = center.request(
      {
        runId,
        agentId: askingAgent,
        orgId: pending.orgId,
        actingUserId: bartek.user.id,
        kind: 'tool',
        title: 'Run command: rm -rf build',
        detail: '',
        tool: 'Bash',
        input: { command: 'rm -rf build' },
      },
      { refuse: { at: Date.now() + TOOL_APPROVAL_REFUSE_AFTER_MS, comment: 'nobody', agentMessage: 'Nobody was available', onRefused: (a) => void (refused = a) } },
    );
    await new Promise((r) => setTimeout(r, 50));
    await pass15Minutes();
    expect(await outcome).toMatchObject({ approved: false, status: 'rejected', decidedBy: null, agentMessage: 'Nobody was available' });
    expect(refused).not.toBeNull();
    await decide(bartek.token, pending.id, 'approve');
    await results(runId);
  });

  it('a person who answers before the 15 minutes wins; the timer then does nothing', async () => {
    const runId = await start(bartek.token, askingAgent, [bash('npm run build')], longFlow({ toolApprovalPolicy: 'refuse_after_15m' }));
    const approval = await asked(runId);
    expect(live()).toHaveLength(1);
    const timer = timers[0]!;
    expect((await decide(bartek.token, approval.id, 'approve')).status).toBe(200);
    // answering cleared the timer; even a late fire cannot change the decision
    expect(timer.cleared).toBe(true);
    timer.fn();
    await new Promise((r) => setTimeout(r, 50));
    expect(await results(runId)).toEqual([true]);
    const [row] = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE id = ${approval.id}`;
    expect(row).toMatchObject({ status: 'approved', decidedBy: bartek.user.id });
    expect(await refusals(runId)).toEqual([]);
  });

  it('the default `wait` (and a run without the mode) keeps waiting as before: no timer', async () => {
    for (const flow of [longFlow(), undefined]) {
      const runId = await start(bartek.token, askingAgent, [bash('npm ci')], flow);
      const approval = await asked(runId);
      expect(live()).toHaveLength(0);
      expect((await decide(bartek.token, approval.id, 'reject')).status).toBe(200);
      expect(await results(runId)).toEqual([false]);
      expect(await refusals(runId)).toEqual([]);
    }
  });

  it('stop rules always wait for a person, also with `refuse_after_15m` (D33, D57, D58)', async () => {
    const runId = await start(bartek.token, fullAgent, [bash('git push origin HEAD:main'), bash('gh pr merge 7 --squash')], longFlow({ toolApprovalPolicy: 'refuse_after_15m' }));
    const push = await asked(runId);
    expect(push.stopRule).toMatchObject({ id: 'git_push_default_branch' });
    expect(live()).toHaveLength(0);
    expect((await decide(bartek.token, push.id, 'approve')).status).toBe(200);
    const merge = await asked(runId);
    expect(merge.stopRule).toMatchObject({ id: 'pr_merge' });
    expect(live()).toHaveLength(0);
    expect((await decide(bartek.token, merge.id, 'reject')).status).toBe(200);
    expect(await results(runId)).toEqual([true, false]);
    expect(await refusals(runId)).toEqual([]);
  });
});

describe('"Approve and finish" (PLQ-561 part 8)', { timeout: 30_000 }, () => {
  async function refusedRun(): Promise<{ runId: Id; refusalId: Id }> {
    // (not `npm publish`: that is a stop rule and would keep waiting)
    const runId = await start(bartek.token, askingAgent, [bash('npm run seed')], longFlow({ toolApprovalPolicy: 'refuse_after_15m' }));
    await asked(runId);
    expect(live()).toHaveLength(1);
    await pass15Minutes();
    expect(await results(runId)).toEqual([false]);
    const [refusal] = await refusals(runId);
    return { runId, refusalId: refusal!.id };
  }

  it('the person the run asked starts the next turn of the same session on their limit; that call is allowed once; the first click wins', async () => {
    const { runId, refusalId } = await refusedRun();
    const session = fakeState().sessions.length;
    const [original] = await t.db<{ providerSessionId: string }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${runId}`;

    const click = await finish(bartek.token, refusalId, 'click-bartek-1');
    expect(click.status).toBe(200);
    const followUp = click.body.runId;
    expect(followUp).not.toBe(runId);
    expect(click.body.refusal.finish).toMatchObject({ by: { id: bartek.user.id }, runId: followUp });
    // the same click again (a retry) returns the same turn; any other click gets 409
    const retry = await finish(bartek.token, refusalId, 'click-bartek-1');
    expect(retry.status).toBe(200);
    expect(retry.body.runId).toBe(followUp);
    expect((await finish(bartek.token, refusalId, 'click-bartek-2')).status).toBe(409);
    // PLQ-607: an admin is not a participant of bartek's run and does not see its refused calls
    expect((await finish(ala.token, refusalId, 'click-ala-1')).status).toBe(404);

    // the clicker runs and pays (D9), resuming the refused run's provider session
    const [row] = await t.db<{ actingUserId: Id; executorUserId: Id | null }[]>`SELECT acting_user_id, executor_user_id FROM agent_runs WHERE id = ${followUp}`;
    expect(row).toEqual({ actingUserId: bartek.user.id, executorUserId: null });
    const detail = await api<{ run: AgentRunDetails & { payer?: { userId: Id } } }>('GET', `/api/agents/runs/${followUp}`, bartek.token);
    expect(detail.body.run.payer?.userId).toBe(bartek.user.id);
    // the turn repeats the call twice: the first is allowed once, the second asks a person again
    const again = await asked(followUp);
    expect(fakeState().sessions[session]!.resumeSessionId).toBe(original!.providerSessionId);
    expect(again.title).toBe('again Bash');
    expect((await decide(bartek.token, again.id, 'reject')).status).toBe(200);
    expect(await results(followUp)).toEqual([true, false]);
    // the allowed use is recorded as an approval decided by the clicker
    const approvals = await t.db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE run_id = ${followUp} ORDER BY created_at`;
    expect(approvals[0]).toMatchObject({ status: 'approved', decidedBy: bartek.user.id, tool: 'Bash' });
    const [after] = await refusals(runId);
    expect(after!.finish?.usedAt).not.toBeNull();
  });

  it('refuses an API token, a member who was not asked, and a session that cannot be continued; nothing is started', async () => {
    const { runId, refusalId } = await refusedRun();
    const runs = async () => Number((await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs`)[0]!.n);
    const before = await runs();
    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const byToken = await finish(token.token, refusalId, 'click-token-1');
    expect(byToken.status).toBe(403);
    expect(byToken.body.error?.key).toBe('approveAndFinishApiToken');
    const byOther = await finish(cezary.token, refusalId, 'click-cezary-1');
    expect([403, 404]).toContain(byOther.status);
    // PLQ-607: an admin is not a participant of bartek's run: its refused calls are not theirs to see
    const byAdmin = await finish(ala.token, refusalId, 'click-ala-2');
    expect(byAdmin.status).toBe(404);
    expect(await runs()).toBe(before);
    expect((await refusals(runId))[0]!.finish).toBeNull();
    // a reset session is gone too
    await t.db`UPDATE agents SET session_reset_at = now() WHERE id = ${askingAgent}`;
    expect((await finish(bartek.token, refusalId, 'click-bartek-3')).status).toBe(410);
    await t.db`UPDATE agents SET session_reset_at = NULL WHERE id = ${askingAgent}`;
    expect(await runs()).toBe(before);
  });

  it('a refusal named by a run of someone who did not claim it grants nothing', async () => {
    const { refusalId } = await refusedRun();
    // cezary's run names bartek's refusal (server-side option): not bound, the call asks a person
    const h = await runAgent(askingAgent, { prompt: `calls:${JSON.stringify([bash('npm run seed')])}`, actingUserId: cezary.user.id, approveOnce: refusalId });
    const approval = await asked(h.runId);
    expect(approval.status).toBe('pending');
    await decide(cezary.token, approval.id, 'reject');
    expect(await results(h.runId)).toEqual([false]);
    const [row] = await t.db<{ finishRunId: Id | null }[]>`SELECT finish_run_id FROM agent_tool_refusals WHERE id = ${refusalId}`;
    expect(row!.finishRunId).toBeNull();
  });
});
