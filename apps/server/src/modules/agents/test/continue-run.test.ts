import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { continueRunMode, type AuthTokenResponse, type Channel, type ChatService, type ContinueRunPreview, type ContinueRunResponse, type Id, type Message } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { changedFiles, continuationContext, continuationPrompt } from '../continue-run.ts';
import { runnerBlockedError } from '../runner-choice.ts';

/** PLQ-612 (D67): continue a finished run: who may, who pays, which session and device, review runs. */

let t: TestApp;
let pluginsDir: string;
let root: string;
let ala: AuthTokenResponse; // org owner (admin)
let bartek: AuthTokenResponse; // member: starts the runs
let cezary: AuthTokenResponse; // member
let dorota: AuthTokenResponse; // member
let orgId = '';
let agentId = '';

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();

const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => Boolean(channels.get(id)?.members.includes(userId)),
  postMessage: async (input: { channelId: string; threadId?: string | null }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null }),
  ensureDirectChannel: async () => ({ channelId: crypto.randomUUID() }),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

function channel(kind: Channel['kind'], members: string[]): Channel {
  const c = { id: crypto.randomUUID(), orgId, kind, name: 'c', topic: '', projectId: null, createdBy: members[0], createdAt: new Date().toISOString(), archivedAt: null, members };
  channels.set(c.id, c as unknown as Channel & { members: string[] });
  return c as unknown as Channel;
}

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

type Handle = { runId: string; done: Promise<{ status: string }> };
const agents = () => t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle>; getHandle(id: Id): Handle | null };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type ContinueReply = ContinueRunResponse & { error?: { code: string; key?: string } };
const continueRun = (token: string, runId: Id, body: { text: string; requestId?: string; fresh?: boolean }) => api<ContinueReply>('POST', `/api/agents/runs/${runId}/continue`, token, body);

async function settled(h: Handle | null): Promise<void> {
  await h?.done;
  await t.bus.idle();
}

/** a finished run of `by`, optionally in a conversation */
async function finishedRun(prompt: string, by: AuthTokenResponse, ch?: Channel): Promise<Id> {
  let context: Record<string, unknown> = {};
  if (ch) {
    const m = {
      id: crypto.randomUUID(),
      channelId: ch.id,
      threadId: null,
      author: { kind: 'user', id: by.user.id },
      body: prompt,
      mentions: [],
      attachments: [],
      reactions: [],
      metadata: {},
      createdAt: new Date().toISOString(),
    };
    messages.set(m.id, m as unknown as Message);
    context = { channelId: ch.id, chatMessageId: m.id, transcript: prompt };
  }
  const h = await agents().runAgent(agentId, { prompt, actingUserId: by.user.id, context });
  await settled(h);
  return h.runId;
}

const runRow = async (id: Id) =>
  (
    await t.db<
      { actingUserId: Id; executorUserId: Id | null; runner: string; context: Record<string, unknown>; status: string }[]
    >`SELECT acting_user_id, executor_user_id, runner, context, status FROM agent_runs WHERE id = ${id}`
  )[0]!;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-continue-run-'));
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@continue.test', 'Ala');
  bartek = await t.login('bartek@continue.test', 'Bartek');
  cezary = await t.login('cezary@continue.test', 'Cezary');
  dorota = await t.login('dorota@continue.test', 'Dorota');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Night shift', permissions: 'full' });
  agentId = res.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

describe('who may continue a run', () => {
  it('refuses API tokens, people who cannot read the run, admins outside a DM (D11), and a run still working', async () => {
    const dm = channel('dm', [bartek.user.id, cezary.user.id]);
    const runId = await finishedRun('hi', bartek, dm);
    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const byToken = await continueRun(token.token, runId, { text: 'more' });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error?.key).toBe('runContinueAppOnly');
    expect((await continueRun(ala.token, runId, { text: 'more' })).status).toBe(404);
    expect((await continueRun(dorota.token, runId, { text: 'more' })).status).toBe(404);
    expect((await continueRun(bartek.token, runId, { text: '   ' })).status).toBe(400);
    // the other DM member may continue: on their own limit
    const ok = await continueRun(cezary.token, runId, { text: 'and the tests' });
    expect(ok.status).toBe(201);
    expect(ok.body.run.actingUserId).toBe(cezary.user.id);
    await settled(agents().getHandle(ok.body.run.id));

    // a run that is still working is corrected while it works, not continued
    await t.db`UPDATE agent_runs SET status = 'running' WHERE id = ${runId}`;
    const busy = await continueRun(bartek.token, runId, { text: 'more' });
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatchObject({ code: 'conflict', key: 'runContinueStillWorking' });
    await t.db`UPDATE agent_runs SET status = 'succeeded' WHERE id = ${runId}`;
  });
});

describe('how a continuation runs', () => {
  it('the payer: the same session, the instruction as it is, linked to the source; a retried request is the same run', async () => {
    const runId = await finishedRun('Write the date helpers', bartek);
    const [orig] = await t.db<{ providerSessionId: string }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${runId}`;
    fakeState().sessions.length = 0;
    const requestId = crypto.randomUUID();
    const res = await continueRun(bartek.token, runId, { text: 'Also add a parser', requestId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ mode: 'same_session', continuesRunId: runId });
    expect(res.body.run.context.continuation).toEqual({ runId, session: 'same' });
    await settled(agents().getHandle(res.body.run.id));
    expect(fakeState().sessions.at(-1)?.resumeSessionId).toBe(orig!.providerSessionId);
    expect(fakeState().prompts.at(-1)).toBe('Also add a parser');
    const again = await continueRun(bartek.token, runId, { text: 'Also add a parser', requestId });
    expect(again.body.run.id).toBe(res.body.run.id);
    const [audit] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'agent.run.continued' AND target = ${runId}`;
    expect(audit!.n).toBeGreaterThanOrEqual(1);
  });

  it('another reader: a new session with the context, on their own limit and devices (D9, D60 c1)', async () => {
    // a group DM: cezary reads the run (D66: a public channel's readers do not, PLQ-607)
    const ch = channel('group_dm', [bartek.user.id, cezary.user.id]);
    const runId = await finishedRun('Refactor the date helpers', bartek, ch);
    // the source ran on Bartek's device
    const dev = await api<{ device: { id: string } }>('POST', '/api/runners/devices', bartek.token, { name: 'Bartek laptop', os: 'linux' });
    await t.db`UPDATE agent_runs SET runner = ${`device:${dev.body.device.id}`}, context = context || ${t.db.json({ runnerTarget: `device:${dev.body.device.id}`, conversationKey: 'k1' })} WHERE id = ${runId}`;
    fakeState().sessions.length = 0;
    const res = await continueRun(cezary.token, runId, { text: 'Now the formatter' });
    expect(res.status).toBe(201);
    expect(res.body.mode).toBe('new_session');
    const row = await runRow(res.body.run.id);
    expect(row).toMatchObject({ actingUserId: cezary.user.id, executorUserId: null });
    expect(row.context['runnerTarget']).toBeUndefined();
    expect(row.context['resumeRunId']).toBeUndefined();
    expect(row.context['conversationKey']).toBeUndefined();
    expect(row.context['channelId']).toBe(ch.id);
    expect(row.context['continuation']).toEqual({ runId, session: 'new' });
    expect(row.runner).not.toBe(`device:${dev.body.device.id}`);
    await settled(agents().getHandle(res.body.run.id));
    expect(fakeState().sessions.at(-1)?.resumeSessionId ?? null).toBeNull();
    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain(`Cezary continues an earlier run (${runId})`);
    expect(prompt).toContain('Original instruction: Refactor the date helpers');
    expect(prompt).toMatch(/New instruction:\nNow the formatter$/);
  });

  it('the payer on their device: the same device (waits while it is offline), or fresh on their own devices', async () => {
    const dev = await api<{ device: { id: string } }>('POST', '/api/runners/devices', bartek.token, { name: 'Bartek desktop', os: 'linux' });
    const runId = await finishedRun('Write docs', bartek);
    await t.db`UPDATE agent_runs SET runner = ${`device:${dev.body.device.id}`}, context = context || ${t.db.json({ runnerTarget: `device:${dev.body.device.id}` })} WHERE id = ${runId}`;
    const same = await continueRun(bartek.token, runId, { text: 'And a changelog' });
    expect(same.status).toBe(201);
    const row = await runRow(same.body.run.id);
    expect(row.context['runnerTarget']).toBe(`device:${dev.body.device.id}`);
    expect(row.context['resumeRunId']).toBe(runId);
    expect(row.runner).toBe(`device:${dev.body.device.id}`);
    // the device is offline: the continuation waits for it (D60 a1), it does not move elsewhere
    const until = Date.now() + 5000;
    while ((await runRow(same.body.run.id)).status !== 'waiting_for_runner' && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    expect((await runRow(same.body.run.id)).status).toBe('waiting_for_runner');
    await t.db`UPDATE agent_runs SET status = 'cancelled', finished_at = now() WHERE id = ${same.body.run.id}`;

    const fresh = await continueRun(bartek.token, runId, { text: 'And a changelog', fresh: true });
    expect(fresh.body.mode).toBe('new_session');
    const freshRow = await runRow(fresh.body.run.id);
    expect(freshRow.context['runnerTarget']).toBeUndefined();
    expect(freshRow.context['resumeRunId']).toBeUndefined();
    expect(freshRow.actingUserId).toBe(bartek.user.id);
    await t.db`UPDATE agent_runs SET status = 'cancelled', finished_at = now() WHERE id = ${fresh.body.run.id} AND status = 'waiting_for_runner'`;
  });

  it('a run with an open result review continues as "Revise" (D28)', async () => {
    const repoDir = join(root, 'repo');
    await mkdir(repoDir, { recursive: true });
    git(['init', '-q', '-b', 'main'], repoDir);
    await writeFile(join(repoDir, 'a.txt'), 'a\n');
    git(['add', '.'], repoDir);
    git(['commit', '-q', '-m', 'init'], repoDir);
    const runId = await finishedRun('Change a', bartek);
    await t.db`UPDATE agent_runs SET cwd = ${repoDir} WHERE id = ${runId}`;
    const [rev] = await t.db<{ id: Id }[]>`
      INSERT INTO agent_result_reviews (org_id, agent_id, workspace, base_sha, status)
      VALUES (${orgId}, ${agentId}, ${repoDir}, ${git(['rev-parse', 'HEAD'], repoDir)}, 'pending') RETURNING id`;
    await t.db`
      INSERT INTO agent_result_versions (review_id, org_id, version, run_id, commit_sha, tree_sha, status)
      VALUES (${rev!.id}, ${orgId}, 1, ${runId}, ${git(['rev-parse', 'HEAD'], repoDir)}, ${git(['rev-parse', 'HEAD^{tree}'], repoDir)}, 'pending')`;
    const res = await continueRun(bartek.token, runId, { text: 'Use uppercase' });
    expect(res.status).toBe(201);
    expect(res.body.mode).toBe('revise');
    const [after] = await t.db<{ status: string; revisionRunId: Id | null }[]>`SELECT status, revision_run_id FROM agent_result_reviews WHERE id = ${rev!.id}`;
    expect(after).toEqual({ status: 'revising', revisionRunId: res.body.run.id });
    await settled(agents().getHandle(res.body.run.id));
  });
});

describe('how a continuation would go (GET, PLQ-613)', () => {
  type PreviewReply = ContinueRunPreview & { error?: { code: string; key?: string } };
  const preview = (token: string, runId: Id) => api<PreviewReply>('GET', `/api/agents/runs/${runId}/continue`, token);

  it('tells the payer "same session", another reader "new session", a DM, a workflow step and a working run; refuses tokens and outsiders', async () => {
    const runId = await finishedRun('Draft the release notes', bartek);
    expect((await preview(bartek.token, runId)).body).toEqual({ runId, mode: 'same_session', payer: true, outsideWorkflow: false, direct: false, windowEndsAt: null, waiting: false, canEnd: false });

    // D66 (PLQ-607): another participant (a group DM member) gets a new session; a public channel
    // reader who is no participant sees the status only, so cannot continue (404)
    const group = channel('group_dm', [bartek.user.id, cezary.user.id]);
    const inGroup = await finishedRun('Sum up the thread', bartek, group);
    expect((await preview(cezary.token, inGroup)).body).toMatchObject({ mode: 'new_session', payer: false, direct: true });
    const pub = channel('public', [bartek.user.id, cezary.user.id]);
    const inChannel = await finishedRun('Sum up the channel', bartek, pub);
    expect((await preview(cezary.token, inChannel)).status).toBe(404);

    const dm = channel('dm', [bartek.user.id, cezary.user.id]);
    const inDm = await finishedRun('hello', bartek, dm);
    expect((await preview(bartek.token, inDm)).body).toMatchObject({ direct: true, payer: true });
    expect((await preview(ala.token, inDm)).status).toBe(404);
    expect((await preview(dorota.token, inDm)).status).toBe(404);

    await t.db`UPDATE agent_runs SET context = context || ${t.db.json({ workflowRunId: crypto.randomUUID() })} WHERE id = ${runId}`;
    expect((await preview(bartek.token, runId)).body.outsideWorkflow).toBe(true);
    await t.db`UPDATE agent_runs SET status = 'running' WHERE id = ${runId}`;
    expect((await preview(bartek.token, runId)).body.mode).toBeNull();
    await t.db`UPDATE agent_runs SET status = 'succeeded' WHERE id = ${runId}`;

    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const byToken = await preview(token.token, runId);
    expect(byToken.status).toBe(403);
    expect(byToken.body.error?.key).toBe('runContinueAppOnly');
  });
});

describe('pure parts', () => {
  it('continueRunMode: review first, then the payer with a session', () => {
    const base = { callerId: 'a', payerId: 'a', openReview: false, fresh: false, sessionExists: true };
    expect(continueRunMode(base)).toBe('same_session');
    expect(continueRunMode({ ...base, sessionExists: false })).toBe('new_session');
    expect(continueRunMode({ ...base, fresh: true })).toBe('new_session');
    expect(continueRunMode({ ...base, callerId: 'b' })).toBe('new_session');
    expect(continueRunMode({ ...base, callerId: 'b', openReview: true })).toBe('revise');
  });

  it('continuationContext never carries the device or session to someone else, nor the workflow', () => {
    const source = { id: 'r1', runner: 'device:d1', context: { taskId: 't1', workflowRunId: 'w1', conversationKey: 'k', runnerTarget: 'device:d1' } };
    const mine = continuationContext(source, { keepPlace: true, continuation: { runId: 'r1', session: 'same' } });
    expect(mine).toEqual({ taskId: 't1', conversationKey: 'k', runnerTarget: 'device:d1', resumeRunId: 'r1', continuation: { runId: 'r1', session: 'same' } });
    const theirs = continuationContext(source, { keepPlace: false, continuation: { runId: 'r1', session: 'new' } });
    expect(theirs).toEqual({ taskId: 't1', continuation: { runId: 'r1', session: 'new' } });
  });

  it('the prompt of a new session carries the result and changed files; the same session gets the text only', () => {
    const source = { id: 'r1', prompt: 'Fix it', result: 'Fixed', error: null, status: 'succeeded' as const };
    expect(continuationPrompt({ text: 'More', by: 'Ala', source, files: ['a.ts'], sameSession: true })).toBe('More');
    const p = continuationPrompt({ text: 'More', by: 'Ala', source, files: ['a.ts', 'b.ts'], sameSession: false });
    expect(p).toContain('- Result: Fixed');
    expect(p).toContain('- Files it changed: a.ts, b.ts');
    expect(
      changedFiles([
        { verb: 'read', object: 'x' },
        { verb: 'edited', object: 'a' },
        { verb: 'created', object: 'b' },
        { verb: 'edited', object: 'a' },
      ]),
    ).toEqual(['a', 'b']);
  });

  it('an expired wait of a same-session continuation offers a fresh start on another device (g1)', () => {
    expect(runnerBlockedError('wait_expired', 'chat', { continuation: true })).toContain('start it fresh in a new session on another of your devices');
    expect(runnerBlockedError('wait_expired', 'chat')).not.toContain('start it fresh');
  });
});
