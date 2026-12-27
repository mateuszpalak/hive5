import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RUNNER_FEATURES, type AuthTokenResponse, type Id, type RunnerJob } from '@hive/contracts';
import { installFakeDevices, type FakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import type { AgentApproval, AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';

let t: TestApp;
let devices: FakeDevices;
let pluginsDir: string;
let user: AuthTokenResponse;
let catalogDir: string;

type RunView = { run: AgentRunDetails; events: PersistedRunEvent[]; approvals: AgentApproval[] };

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(user.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const runOf = async (runId: Id) => (await api<RunView>('GET', `/api/agents/runs/${runId}`)).body;

async function createAgent(skills: string[] = []): Promise<AgentDetails> {
  return (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: `Worker ${crypto.randomUUID().slice(0, 6)}`, permissions: 'full', skills })).body.agent;
}

async function writeSkill(slug: string, instructions: string): Promise<void> {
  const dir = join(catalogDir, 'skills', slug, '1.0.0');
  await mkdir(join(dir, 'refs'), { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ kind: 'skill', slug, name: slug, version: '1.0.0', description: `About ${slug}` }));
  await writeFile(join(dir, 'SKILL.md'), instructions);
  await writeFile(join(dir, 'refs', 'more.md'), 'more');
}

const notesOf = async (runId: Id) => (await runOf(runId)).events.flatMap((e) => (e.type === 'thinking' ? [(e.data as { text: string }).text] : []));

async function startWaitingRun(): Promise<{ runId: Id; job: RunnerJob }> {
  const agent = await createAgent();
  const { run } = (await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'wait' })).body;
  await waitUntil(async () => (await runOf(run.id)).run.status === 'running' && fakeState().sessions.length > 0);
  return { runId: run.id, job: devices.jobOf(run.id)! };
}

function callRunMcp(token: string, method: string, params: object = {}) {
  return t.app.inject({
    method: 'POST',
    url: '/mcp/run',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-device-catalog-'));
  for (const slug of ['review', 'triage']) await writeSkill(slug, `# ${slug} 1`);
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  devices = installFakeDevices(t);
  user = await t.login('ola@device-run.test', 'Ola');
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

beforeEach(() => {
  fakeState().connected = true;
  fakeState().sessions.length = 0;
});

describe('a run on a device of the payer', () => {
  it('the same idempotency key returns the same run, also after it finished', async () => {
    const agent = await createAgent();
    const start = (idempotencyKey: string) => t.services.agents.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id, idempotencyKey });
    const [a, b] = await Promise.all([start('wf:1:step:1'), start('wf:1:step:1')]);
    expect(a.runId).toBe(b.runId);
    expect(await a.done).toMatchObject({ status: 'succeeded' });
    const again = await start('wf:1:step:1');
    expect(again.runId).toBe(a.runId);
    expect(await again.done).toMatchObject({ status: 'succeeded' });
    const other = await start('wf:1:step:2');
    expect(other.runId).not.toBe(a.runId);
    await other.done;
    expect(devices.jobs.filter((job) => job.agentId === agent.id)).toHaveLength(2);
  });

  it('/mcp/run serves the run tools only to the token of an active run', async () => {
    const { runId, job } = await startWaitingRun();
    const token = job.mcp!.token;
    expect((await callRunMcp('hive_run_nope', 'tools/list')).statusCode).toBe(401);
    const names = (await callRunMcp(token, 'tools/list')).json<{ result: { tools: { name: string }[] } }>().result.tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['search_knowledge', 'create_task', 'request_approval']));
    const unavailable = await callRunMcp(token, 'tools/call', { name: 'recall', arguments: { query: 'x' } });
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.body).toContain('is not available');

    const waiting = callRunMcp(token, 'tools/call', { name: 'request_approval', arguments: { title: 'Deploy?', detail: 'prod' } }).then((res) => res);
    await waitUntil(async () => (await runOf(runId)).approvals.some((x) => x.title === 'Deploy?'));
    const asked = (await runOf(runId)).approvals.find((x) => x.title === 'Deploy?')!;
    expect((await api('POST', `/api/agents/approvals/${asked.id}`, { decision: 'approve' })).status).toBe(200);
    const streamed = await waiting;
    expect(streamed.headers['content-type']).toContain('text/event-stream');
    expect(streamed.body).toMatch(/^event: message\ndata: .*approved/m);

    expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
    await waitUntil(async () => (await runOf(runId)).run.status === 'cancelled');
    expect((await callRunMcp(token, 'tools/list')).statusCode).toBe(410);
  });

  it('is steered and cancelled by the person who started it', async () => {
    const { runId } = await startWaitingRun();
    expect((await api('POST', `/api/agents/runs/${runId}/steer`, { text: 'use TypeScript' })).status).toBe(200);
    expect(devices.steered).toContainEqual({ runId, text: 'use TypeScript' });
    await waitUntil(async () => (await runOf(runId)).events.some((e) => e.type === 'user_message'));
    const steered = (await runOf(runId)).events.find((e) => e.type === 'user_message');
    expect(steered?.data).toMatchObject({ type: 'user_message', text: 'use TypeScript', mode: 'steer', authorId: user.user.id });
    const [audit] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE target = ${runId} AND action = 'agent.run.steered'`;
    expect(audit?.n).toBe(1);

    expect((await api('POST', `/api/agents/runs/${runId}/cancel`, {})).status).toBe(200);
    await waitUntil(async () => (await runOf(runId)).run.status === 'cancelled');
    expect((await runOf(runId)).run.error).toMatch(/Cancelled by/);
  });
});

describe('the MCP token of a device run (PLQ-890)', () => {
  const storedJob = async (runId: Id) => (await t.db<{ job: string }[]>`SELECT runner_job::text AS job FROM agent_runs WHERE id = ${runId}`)[0]!.job;

  it('goes to the device and is not stored in the run', async () => {
    const { runId, job } = await startWaitingRun();
    expect(job.mcp?.token).toMatch(/^hive_run_/);
    expect(await storedJob(runId)).not.toContain('hive_run_');
    await api('POST', `/api/agents/runs/${runId}/cancel`);
  });

  it('is issued when a waiting run starts, so none exists while it waits', async () => {
    const agent = await createAgent();
    const device = devices.deviceOf(user.user.id, agent.orgId);
    await devices.setOnline(device.id, false);
    const { runId } = await t.services.agents.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id });
    await waitUntil(async () => (await runOf(runId)).run.status === 'waiting_for_runner');
    expect(await storedJob(runId)).not.toContain('hive_run_');
    expect(await t.db`SELECT 1 FROM agent_run_tokens WHERE run_id = ${runId}`).toHaveLength(0);
    await devices.setOnline(device.id, true);
    await waitUntil(async () => (await runOf(runId)).run.status === 'succeeded');
    const ofFinishedRun = await callRunMcp(devices.jobOf(runId)!.mcp!.token, 'tools/list');
    expect(ofFinishedRun.statusCode).toBe(410);
    expect(await storedJob(runId)).not.toContain('hive_run_');
  });
});

describe('skills of a device run (D148)', () => {
  const run = async (agent: AgentDetails) => {
    const started = await t.services.agents.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id });
    expect(await started.done).toMatchObject({ status: 'succeeded' });
    return { runId: started.runId, job: devices.jobOf(started.runId)! };
  };
  const decoded = (job: RunnerJob) => job.skills?.map((s) => ({ ...s, files: s.files.map((f) => [f.path, Buffer.from(f.dataBase64, 'base64').toString('utf8')]) }));

  it('the job carries the skills with their files, and a missing one is said in the run', async () => {
    const { runId, job } = await run(await createAgent(['review', 'nope']));
    expect(decoded(job)).toEqual([
      {
        slug: 'review',
        description: 'About review',
        entry: 'SKILL.md',
        files: [
          ['SKILL.md', '# review 1'],
          ['refs/more.md', 'more'],
        ],
      },
    ]);
    expect(await notesOf(runId)).toContain('Skills not available in this run: nope (not installed).');
    expect(job.systemPrompt).not.toContain('## Skills');
    const [stored] = await t.db<{ job: RunnerJob }[]>`SELECT runner_job AS job FROM agent_runs WHERE id = ${runId}`;
    expect(stored?.job).not.toHaveProperty('skills');
  });

  it('a device that cannot receive skills gets the job without them, and the run says so', async () => {
    devices.features = new Set(RUNNER_FEATURES.filter((f) => f !== 'run_skills'));
    try {
      const { runId, job } = await run(await createAgent(['review', 'triage']));
      expect(job).not.toHaveProperty('skills');
      expect(job.systemPrompt).not.toContain('About review');
      expect(await notesOf(runId)).toContain(
        'The device has an older Hive5 version that cannot receive skills, so this run works without: review, triage. Update the Hive5 app on the device to use them.',
      );
    } finally {
      devices.features = new Set(RUNNER_FEATURES);
    }
  });

  it('an agent without skills sends none and says nothing', async () => {
    const { runId, job } = await run(await createAgent());
    expect(job).not.toHaveProperty('skills');
    expect((await notesOf(runId)).join(' ')).not.toMatch(/skill/i);
  });

  it('a run that waited for its device gets the skills as they are when it starts', async () => {
    const agent = await createAgent(['triage']);
    const device = devices.deviceOf(user.user.id, agent.orgId);
    await devices.setOnline(device.id, false);
    const { runId } = await t.services.agents.runAgent(agent.id, { prompt: 'Step 1', actingUserId: user.user.id });
    await waitUntil(async () => (await runOf(runId)).run.status === 'waiting_for_runner');
    await writeSkill('triage', '# triage 2');
    await devices.setOnline(device.id, true);
    await waitUntil(async () => (await runOf(runId)).run.status === 'succeeded');
    expect(decoded(devices.jobOf(runId)!)?.[0]?.files[0]).toEqual(['SKILL.md', '# triage 2']);
  });
});
