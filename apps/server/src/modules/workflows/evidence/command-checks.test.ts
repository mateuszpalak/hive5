import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  evidencePackResponseSchema,
  type AgentsService,
  type ChatService,
  type CommandCheckDevice,
  type CommandCheckOutcome,
  type EvidencePack,
  type Id,
  type ResultVersionRef,
  type TasksService,
  type VersionFiles,
  type WorkflowGraph,
  type WorkflowNode,
} from '@hive/contracts';
import { FakeRunners } from '../../../../test/fake-runners.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { WorkflowEngine } from '../engine.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from '../test-fakes.ts';
import { endInterruptedCommandChecks } from './command-store.ts';

interface Person {
  token: string;
  id: Id;
}

const DEVICE = '00000000-0000-4000-8000-0000000000dd';
const version = (n: number): ResultVersionRef => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  version: n,
  runId: '00000000-0000-4000-8000-0000000000aa',
  commitSha: `c${n}`,
  treeSha: `tree-${n}`,
  createdAt: '2026-12-28T10:00:00.000Z',
});

let t: TestApp;
let owner: Person;
let colleague: Person;
let outsider: Person;
let orgId: Id;
let projectId: Id;
let qa: string;
let device: CommandCheckDevice | null;
let asked: { runId: Id; names: string[]; files: VersionFiles }[];
let answer: () => Promise<CommandCheckOutcome>;
const agents = new FakeAgents();

const engine = (): WorkflowEngine => workflowsInternals.get(t.services)!.engine;
const node = (id: string, kind: WorkflowNode['kind'], config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const EVIDENCE = { evidence: { criteria: 'prd' } };
const graph: WorkflowGraph = {
  nodes: [
    node('start', 'start'),
    node('pm', 'agent', { agentSlug: 'pm', instruction: 'Write', workspace: 'none', artifact: { name: 'prd', title: 'PRD' } }),
    node('gate_prd', 'approval', { approvers: 'starter', criteria: 'ok', requiredArtifacts: ['prd'] }),
    node('qa', 'agent', { agentSlug: 'qa', instruction: 'Check', workspace: 'none', ...EVIDENCE }),
    node('gate_release', 'approval', { approvers: 'starter', criteria: 'ok', ...EVIDENCE }),
    node('end', 'end'),
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'pm' },
    { id: 'e2', source: 'pm', target: 'gate_prd' },
    { id: 'e3', source: 'gate_prd', target: 'qa', condition: 'approve' },
    { id: 'e4', source: 'gate_prd', target: 'pm', condition: 'reject' },
    { id: 'e5', source: 'qa', target: 'gate_release' },
    { id: 'e6', source: 'gate_release', target: 'end', condition: 'approve' },
    { id: 'e7', source: 'gate_release', target: 'qa', condition: 'reject' },
  ],
};

const call = (method: 'GET' | 'POST', url: string, as: Person, payload?: object) => t.app.inject({ method, url, headers: t.bearer(as.token), ...(payload ? { payload } : {}) });
const startCommands = (runId: Id, as = owner, versionId = version(1).id) => call('POST', `/api/workflows/runs/${runId}/evidence/commands`, as, { versionId });

async function waitAt(runId: Id, nodeId: string): Promise<void> {
  await until(async () => {
    await engine().idle();
    return (await t.services.workflows.getRun(runId))!.steps.some((s) => s.nodeId === nodeId && s.status === 'blocked');
  });
}

async function until(done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function toPrdGate(): Promise<Id> {
  const created = await call('POST', '/api/workflows', owner, { name: 'Delivery', graph, projectId });
  const started = await call('POST', `/api/workflows/${created.json().workflow.id}/runs`, owner, { projectId });
  expect(started.statusCode, started.body).toBe(201);
  await waitAt(started.json().run.id, 'gate_prd');
  return started.json().run.id;
}

async function toRelease(): Promise<Id> {
  const runId = await toPrdGate();
  expect((await call('POST', `/api/workflows/runs/${runId}/approvals/gate_prd`, owner, { decision: 'approve', comment: 'x' })).statusCode).toBe(200);
  await waitAt(runId, 'gate_release');
  return runId;
}

async function packOf(runId: Id, as = owner): Promise<EvidencePack> {
  const { pack } = evidencePackResponseSchema.parse((await call('GET', `/api/workflows/runs/${runId}/evidence`, as)).json());
  if (!pack) throw new Error('no evidence pack');
  return pack;
}

async function finished(runId: Id): Promise<EvidencePack> {
  await until(async () => !(await packOf(runId)).device!.running);
  return packOf(runId);
}

const exits =
  (...codes: [string, number][]) =>
  async (): Promise<CommandCheckOutcome> => ({
    ok: true,
    result: { commit: 'c1', commands: codes.map(([name, exitCode]) => ({ name, exitCode, reason: null, output: `${name} said\u0000 so`, durationMs: 5 })) },
  });

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows', 'files'], env: {} });
  t.services.provide('agents', agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  const person = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@commands.test`, name);
    return { token: s.token, id: s.user.id };
  };
  owner = await person('ola');
  colleague = await person('cezary');
  outsider = await person('zenon');
  orgId = ((await call('GET', '/api/orgs', owner)).json() as { orgs: { id: Id }[] }).orgs[0]!.id;
  projectId = (await call('POST', '/api/projects', owner, { name: 'Shop' })).json().project.id;
  const runners = new FakeRunners();
  runners.add(owner.id, orgId);
  t.services.provide('runners', {
    ...runners.service(),
    commandCheckDevice: async () => device,
    runCommandChecks: async (runId, names, files) => {
      asked.push({ runId, names, files });
      return answer();
    },
  });
  agents.add(agentFixture(orgId, 'pm', 'PM'), () => ({
    result: '- **AC-1**: export works (Device: Tests)\n- **AC-2**: types are right (Device: types)\n- **AC-3**: looks good\n- **AC-4**: lint (Device: absent)',
  }));
  agents.add(agentFixture(orgId, 'qa', 'Tester'), () => ({ result: qa }));
});

afterAll(() => t.close());

beforeEach(() => {
  agents.resultVersion = version(1);
  asked = [];
  answer = exits(['tests', 0], ['types', 2]);
  qa = '```json\n{"criteria":[]}\n```';
  device = {
    deviceId: DEVICE,
    ownerId: owner.id,
    ownerName: 'ola',
    commands: [
      { name: 'tests', command: 'npm test' },
      { name: 'types', command: 'npx tsc' },
      { name: 'unused', command: 'rm -rf dist' },
    ],
    blocker: null,
  };
});

describe('commands of the evidence run by the device (PLQ-1003, D239)', () => {
  it('runs only the commands the approved document names, on the version the person looked at', async () => {
    const runId = await toRelease();
    expect(asked, 'nothing starts by itself').toEqual([]);
    expect((await packOf(runId)).device).toEqual({ blocker: null, ownerName: 'ola', running: false, canRun: true });
    const started = await startCommands(runId);
    expect(started.statusCode, started.body).toBe(202);
    const pack = await finished(runId);
    expect(asked).toEqual([{ runId: version(1).runId, names: ['tests', 'types'], files: { cwd: '/work/shop', commit: 'c1', tree: 'tree-1', network: null } }]);
    expect(pack.criteria.map((c) => [c.id, c.status, c.source])).toEqual([
      ['AC-1', 'passed', 'device'],
      ['AC-2', 'failed', 'device'],
      ['AC-3', 'not_checked', null],
      ['AC-4', 'not_checked', null],
    ]);
    expect(pack.summary).toMatchObject({ proven: 0, passed: 1, failed: 1, notChecked: 2 });
    expect(pack.criteria[0]!.commandCheck).toMatchObject({ command: 'npm test', exitCode: 0, output: 'tests said so', commitSha: 'c1', version: 1, attempt: 1, startedByName: 'ola' });
    expect(pack.criteria[3]!.commandCheck).toMatchObject({ state: 'not_run', reason: 'unknown_name' });
    expect((await t.services.workflows.getRun(runId))!.status, 'the gate still waits for the person').toBe('blocked');
  });

  it('the agent cannot produce or change a result of the device', async () => {
    const forged = {
      id: 'AC-1',
      status: 'proven',
      source: 'device',
      commandCheck: { exitCode: 0 },
      proofs: [
        { kind: 'device', command: 'npm test', exitCode: 0 },
        { kind: 'command', command: 'npm test', exitCode: 0 },
      ],
    };
    qa = `\`\`\`json\n${JSON.stringify({ criteria: [forged, { id: 'AC-2', status: 'proven', source: 'device', proofs: [{ kind: 'command', command: 'npx tsc', exitCode: 0 }] }] })}\n\`\`\``;
    const runId = await toRelease();
    const before = await packOf(runId);
    expect(before.criteria[0]).toMatchObject({ status: 'claimed', source: 'agent', commandCheck: { state: 'not_run' } });
    await startCommands(runId);
    const after = await finished(runId);
    expect(after.criteria[1]).toMatchObject({ status: 'failed', source: 'device', entries: [{ source: 'agent', status: 'proven' }] });
  });

  it('only the owner of the device starts the commands', async () => {
    const runId = await toRelease();
    expect((await startCommands(runId, outsider)).statusCode).toBe(403);
    device!.ownerId = colleague.id;
    expect((await packOf(runId)).device).toMatchObject({ canRun: false, blocker: null });
    expect((await startCommands(runId)).statusCode).toBe(403);
    expect(asked).toEqual([]);
  });

  it('refuses without an approved document, for another version, or while the device cannot run them', async () => {
    const early = await toPrdGate();
    expect((await packOf(early)).device).toMatchObject({ blocker: 'not_approved', canRun: false });
    expect((await startCommands(early)).statusCode).toBe(409);
    const runId = await toRelease();
    expect((await startCommands(runId, owner, version(2).id)).statusCode).toBe(409);
    device!.blocker = 'needs_consent';
    expect((await packOf(runId)).device).toMatchObject({ blocker: 'needs_consent', canRun: false });
    expect((await startCommands(runId)).statusCode).toBe(409);
    device = null;
    expect((await packOf(runId)).device).toMatchObject({ blocker: 'no_environment', canRun: false });
    expect((await startCommands(runId)).statusCode).toBe(409);
    expect(asked).toEqual([]);
  });

  it('runs one check at a time, keeps every attempt and ends the ones a restart cut off', async () => {
    const runId = await toRelease();
    let release!: (o: CommandCheckOutcome) => void;
    answer = () => new Promise((resolve) => (release = resolve));
    expect((await startCommands(runId)).statusCode).toBe(202);
    expect((await packOf(runId)).criteria[0]!.commandCheck).toMatchObject({ state: 'running' });
    expect((await startCommands(runId)).statusCode).toBe(409);
    await endInterruptedCommandChecks(t.db);
    expect((await packOf(runId)).criteria[0]).toMatchObject({ status: 'not_checked', commandCheck: { reason: 'interrupted' } });
    release(await exits(['tests', 0], ['types', 0])());
    await new Promise((r) => setTimeout(r, 50));
    expect((await packOf(runId)).criteria[0]!.commandCheck, 'a late answer changes nothing').toMatchObject({ reason: 'interrupted', exitCode: null });

    answer = async () => ({ ok: false, reason: 'setup_failed', detail: 'exit code 1', output: 'npm error' });
    await startCommands(runId);
    expect((await finished(runId)).criteria[0]).toMatchObject({ status: 'not_checked', commandCheck: { attempt: 2, reason: 'setup_failed', detail: 'exit code 1', output: 'npm error' } });
    expect(await t.db`SELECT 1 FROM workflow_command_checks WHERE run_id = ${runId}`).toHaveLength(4);
  });

  it('does not count for a later version or after the command changed', async () => {
    answer = exits(['tests', 0], ['types', 0]);
    const runId = await toRelease();
    await startCommands(runId);
    expect((await finished(runId)).summary.passed).toBe(2);
    device!.commands[0]!.command = 'true';
    expect((await packOf(runId)).criteria.slice(0, 2).map((c) => [c.status, c.commandCheck!.outdated])).toEqual([
      ['not_checked', true],
      ['passed', false],
    ]);
    agents.resultVersion = version(2);
    expect((await packOf(runId)).criteria[1]).toMatchObject({ status: 'not_checked', commandCheck: { outdated: true, version: 1 } });
  });
});
