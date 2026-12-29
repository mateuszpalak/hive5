import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  projectTaskStagesResponseSchema,
  taskDetailResponseSchema,
  taskProgressResponseSchema,
  type Id,
  type JsonObject,
  type TaskProgress,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowRunStatus,
  type WorkflowStepStatus,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { workflowsInternals } from '../index.ts';
import { projectTaskStages } from './load.ts';

type Person = { token: string; id: Id };

let t: TestApp;
let admin: Person;
let starter: Person;
let outsider: Person;
let orgId: Id;
let projectId: Id;
let agentId: Id;
let workflowId: Id;

const n = (id: string, kind: WorkflowNodeKind, label: string, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const nodes = [
  n('start', 'start', 'Start'),
  n('plan', 'agent', 'Plan the export', { agentSlug: 'tech-planner' }),
  n('gate_plan', 'approval', 'Approve the secret plan'),
  n('build', 'agent', 'Write the export', { agentSlug: 'implementer' }),
  n('end', 'end', 'End'),
];
const graph: WorkflowGraph = { nodes, edges: nodes.slice(1).map((node, i) => ({ id: `e${i}`, source: nodes[i]!.id, target: node.id })) };

const get = (url: string, as: Person) => t.app.inject({ method: 'GET', url, headers: { ...t.bearer(as.token), 'x-hive-org': orgId } });
const progressOf = async (taskId: Id, as: Person): Promise<TaskProgress | null> => {
  const res = await get(`/api/workflows/tasks/${taskId}/progress`, as);
  expect(res.statusCode, res.body).toBe(200);
  return taskProgressResponseSchema.parse(res.json()).progress;
};
const boardResponse = async (as: Person) => projectTaskStagesResponseSchema.parse((await get(`/api/workflows/projects/${projectId}/task-stages`, as)).json());
const boardOf = async (as: Person) => (await boardResponse(as)).stages;

async function insert(rows: Promise<{ id: Id }[]>): Promise<Id> {
  return (await rows)[0]!.id;
}

async function task(title = 'Export orders', links: JsonObject[] = []): Promise<Id> {
  const res = await t.app.inject({ method: 'POST', url: '/api/tasks', headers: { ...t.bearer(starter.token), 'x-hive-org': orgId }, payload: { projectId, title } });
  expect(res.statusCode, res.body).toBe(201);
  const id = (res.json() as { task: { id: Id } }).task.id;
  if (links.length) await t.db`UPDATE tasks SET links = ${t.db.json(links as never)} WHERE id = ${id}`;
  return id;
}

type Steps = Record<string, WorkflowStepStatus | [WorkflowStepStatus, JsonObject]>;
const kindOf = (nodeId: string) => nodes.find((node) => node.id === nodeId)!.kind;

async function run(taskId: Id, status: WorkflowRunStatus, steps: Steps, opts: { flowId?: Id; minutesAgo?: number } = {}): Promise<Id> {
  const id = await insert(t.db<{ id: Id }[]>`
    INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, project_id, task_id, status, started_by_kind, started_by_id, acting_user_id, flow_id, started_at)
    VALUES (${workflowId}, 1, ${orgId}, ${projectId}, ${taskId}, ${status}, 'user', ${starter.id}, ${starter.id}, ${opts.flowId ?? null}, now() - ${opts.minutesAgo ?? 0} * interval '1 minute') RETURNING id`);
  for (const [nodeId, value] of Object.entries(steps)) {
    const [stepStatus, meta] = Array.isArray(value) ? value : [value, {}];
    await t.db`INSERT INTO workflow_steps (run_id, node_id, node_kind, status, meta) VALUES (${id}, ${nodeId}, ${kindOf(nodeId)}, ${stepStatus}, ${t.db.json(meta as never)})`;
  }
  return id;
}

async function agentRun(status: string, context: JsonObject, opts: { prompt?: string; cost?: number; payer?: Person } = {}): Promise<Id> {
  const payer = opts.payer ?? starter;
  const id = await insert(t.db<{ id: Id }[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, prompt, provider, status, context, project_id)
    VALUES (${agentId}, ${orgId}, ${payer.id}, ${opts.prompt ?? 'x'}, 'fake', ${status}, ${t.db.json(context as never)}, ${projectId}) RETURNING id`);
  if (opts.cost !== undefined) {
    await t.db`INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, cost_usd) VALUES (${id}, ${agentId}, ${orgId}, ${payer.id}, 1, 'fake', ${opts.cost})`;
  }
  return id;
}

let nextNumber = 1;
async function pullRequest(runId: Id, link: 'branch' | 'trigger', state: 'open' | 'merged' | 'closed'): Promise<void> {
  const id = await insert(t.db<{ id: Id }[]>`
    INSERT INTO workflow_pull_requests (org_id, repo, number, url, state, ended_at)
    VALUES (${orgId}, 'acme/app', ${nextNumber++}, 'https://github.com/acme/app/pull/1', ${state}, ${state === 'open' ? null : new Date()}) RETURNING id`);
  await t.db`INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link) VALUES (${id}, ${runId}, ${link})`;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'agents', 'tasks', 'workflows', 'knowledge'] });
  const login = async (email: string, name: string): Promise<Person> => {
    const r = await t.login(email, name);
    return { token: r.token, id: r.user.id };
  };
  admin = await login('owner@example.com', 'Olga');
  starter = await login('starter@example.com', 'Stan');
  outsider = await login('outsider@example.com', 'Olek');
  orgId = (await t.identity.listOrgs(admin.id))[0]!.id;
  const project = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(admin.token), payload: { name: 'Shop' } });
  projectId = (project.json() as { project: { id: Id } }).project.id;
  agentId = await insert(t.db<{ id: Id }[]>`INSERT INTO agents (org_id, slug, name, owner_id) VALUES (${orgId}, 'writer', 'Writer', ${starter.id}) RETURNING id`);
  const created = await t.app.inject({ method: 'POST', url: '/api/workflows', headers: t.bearer(starter.token), payload: { name: 'Delivery', graph } });
  expect(created.statusCode, created.body).toBe(201);
  workflowId = (created.json() as { workflow: { id: Id } }).workflow.id;
});

afterAll(() => t?.close());

describe('the stage of a task (PLQ-914, D192)', () => {
  it('a task without a workflow has no progress and no chip', async () => {
    const id = await task();
    expect(await progressOf(id, starter)).toBeNull();
    expect(await boardOf(starter)).not.toHaveProperty(id);
  });

  it('the board and the task agree, also when an agent asks or a pull request is open', async () => {
    const waiting = await task();
    await run(waiting, 'blocked', { plan: 'succeeded', gate_plan: 'blocked', build: 'pending' });
    const asking = await task();
    const askingRun = await run(asking, 'running', { plan: 'succeeded', gate_plan: 'succeeded', build: 'running' });
    await agentRun('blocked', { workflowRunId: askingRun, workflowNodeId: 'build', taskId: asking });
    const inReview = await task();
    await pullRequest(await run(inReview, 'succeeded', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' }), 'branch', 'open');
    const onlyStarted = await task();
    await pullRequest(await run(onlyStarted, 'succeeded', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' }), 'trigger', 'open');

    const board = await boardOf(outsider);
    expect(board[waiting]).toEqual({ stage: 'plan', state: 'waiting' });
    expect(board[asking]).toEqual({ stage: 'build', state: 'waiting' });
    expect(board[inReview]).toEqual({ stage: 'pr', state: 'open' });
    expect(board[onlyStarted]).toEqual({ stage: 'build', state: 'done' });
    expect((await progressOf(asking, outsider))?.stages).toEqual([
      { stage: 'plan', state: 'done' },
      { stage: 'build', state: 'waiting' },
    ]);
    expect((await progressOf(inReview, outsider))?.stages.at(-1)).toEqual({ stage: 'pr', state: 'open' });
  });

  it('a later revision replaces the run it came from, a cancelled one does not', async () => {
    const id = await task();
    const first = await run(id, 'succeeded', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' }, { minutesAgo: 10 });
    const second = await run(id, 'running', { plan: 'running' }, { flowId: first, minutesAgo: 5 });
    expect((await boardOf(starter))[id]).toEqual({ stage: 'plan', state: 'working' });
    expect((await progressOf(id, starter))?.run.id).toBe(second);
    await t.db`UPDATE workflow_runs SET status = 'cancelled' WHERE id = ${second}`;
    expect((await boardOf(starter))[id]).toEqual({ stage: 'build', state: 'done' });
    expect((await progressOf(id, starter))?.run.id).toBe(first);
  });

  it('the newest attempt of a step decides', async () => {
    const id = await task();
    const runId = await run(id, 'running', { plan: 'succeeded', gate_plan: 'succeeded', build: 'failed' });
    await t.db`INSERT INTO workflow_steps (run_id, node_id, node_kind, attempt, status) VALUES (${runId}, 'build', 'agent', 2, 'running')`;
    expect((await boardOf(starter))[id]).toEqual({ stage: 'build', state: 'working' });
  });
});

describe('all stages on the board (PLQ-942, D207)', () => {
  const twice = async (id: Id, second: Steps) => {
    const runId = await run(id, 'running', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' });
    for (const [nodeId, status] of Object.entries(second)) {
      await t.db`INSERT INTO workflow_steps (run_id, node_id, node_kind, attempt, status) VALUES (${runId}, ${nodeId}, ${kindOf(nodeId)}, 2, ${status as string})`;
    }
  };

  it('gives every task the same stages as the strip in the open task, to every member', async () => {
    const cases: Record<string, (id: Id) => Promise<unknown>> = {
      'plan:todo build:todo': (id) => run(id, 'running', {}),
      'plan:waiting build:todo': (id) => run(id, 'blocked', { plan: 'succeeded', gate_plan: 'blocked' }),
      'plan:done build:failed': (id) => run(id, 'failed', { plan: 'succeeded', gate_plan: 'succeeded', build: 'failed' }),
      'plan:done build:stopped': (id) => run(id, 'cancelled', { plan: 'succeeded', gate_plan: 'succeeded', build: 'running' }),
      'plan:skipped build:done': (id) => run(id, 'succeeded', { plan: 'skipped', gate_plan: 'skipped', build: 'succeeded' }),
      'plan:working build:todo': (id) => twice(id, { plan: 'running', gate_plan: 'pending', build: 'pending' }),
      'plan:done build:done pr:closed': async (id) => pullRequest(await run(id, 'succeeded', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' }), 'branch', 'closed'),
      'plan:done build:done pr:done': async (id) => pullRequest(await run(id, 'succeeded', { plan: 'succeeded', gate_plan: 'succeeded', build: 'succeeded' }), 'branch', 'merged'),
    };
    const ids: Record<string, Id> = {};
    for (const [expected, prepare] of Object.entries(cases)) await prepare((ids[expected] = await task()));
    for (const viewer of [starter, outsider, admin]) {
      const { allStages } = await boardResponse(viewer);
      for (const [expected, id] of Object.entries(ids)) {
        expect(allStages?.[id]?.map((s) => `${s.stage}:${s.state}`).join(' ')).toBe(expected);
        expect((await progressOf(id, viewer))!.stages).toEqual(allStages![id]);
      }
    }
  });

  it('says only the stage and its state, and nothing for a task without stages', async () => {
    const without = await task();
    const id = await task();
    await run(id, 'blocked', { plan: 'succeeded', gate_plan: 'blocked' });
    const raw = (await get(`/api/workflows/projects/${projectId}/task-stages`, outsider)).json() as { allStages: Record<Id, object[]> };
    expect(raw.allStages).not.toHaveProperty(without);
    expect(raw.allStages[id]!.map((s) => Object.keys(s).toSorted())).toEqual([
      ['stage', 'state'],
      ['stage', 'state'],
    ]);
  });
});

describe('who sees what of a task (D9, D11, D66)', () => {
  it('names the waiting step only to the people of the run; others and admins get a generic row', async () => {
    const id = await task();
    const runId = await run(id, 'blocked', { plan: 'succeeded', gate_plan: 'blocked' });
    const [mine] = (await progressOf(id, starter))!.waiting;
    expect(mine).toMatchObject({ kind: 'gate', title: 'Approve the secret plan', workflowRunId: runId, nodeId: 'gate_plan' });
    for (const viewer of [outsider, admin]) {
      const progress = (await progressOf(id, viewer))!;
      expect(progress.run.readable).toBe(false);
      expect(progress.waiting).toEqual([expect.objectContaining({ kind: null, title: null, mine: false, workflowRunId: runId })]);
      expect(JSON.stringify(progress)).not.toContain('secret');
    }
  });

  it('shows the request of an agent run and its cost only to those who may read them', async () => {
    const id = await task();
    const runId = await run(id, 'running', { plan: 'running' });
    await agentRun('blocked', { workflowRunId: runId, workflowNodeId: 'plan', taskId: id }, { prompt: 'Read the secret customer list', cost: 1.5 });
    await agentRun('succeeded', { workflowRunId: runId, workflowNodeId: 'plan', taskId: id }, { cost: 0.25, payer: outsider });

    const own = (await progressOf(id, starter))!;
    expect(own.waiting).toEqual([expect.objectContaining({ kind: 'question', title: 'Read the secret customer list', mine: true })]);
    const all = { costUsd: 1.75, partial: false, countedRuns: 2, hiddenRuns: 0 };
    expect(own.cost).toEqual(all);
    const theirs = (await progressOf(id, outsider))!;
    expect(theirs.waiting).toEqual([expect.objectContaining({ kind: null, title: null, mine: false })]);
    expect(theirs.cost).toEqual({ costUsd: 0.25, partial: false, countedRuns: 1, hiddenRuns: 1 });
    const adminView = (await progressOf(id, admin))!;
    expect(adminView.waiting[0]).toMatchObject({ kind: null, title: null });
    expect(adminView.cost).toEqual(all);
  });

  it('gives a member with no counted run no cost at all', async () => {
    const id = await task();
    const other = await t.login('other@example.com', 'Ola');
    const runId = await run(id, 'running', { plan: 'running' });
    await agentRun('running', { workflowRunId: runId, workflowNodeId: 'plan' }, { payer: admin, cost: 3 });
    expect((await progressOf(id, { token: other.token, id: other.user.id }))!.cost).toBeNull();
  });

  it('hides tasks and projects of another organization', async () => {
    const id = await task();
    const [org] = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Other', 'other') RETURNING id`;
    await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${org!.id}, ${outsider.id}, 'owner')`;
    const asOther = (url: string) => t.app.inject({ method: 'GET', url, headers: { ...t.bearer(outsider.token), 'x-hive-org': org!.id } });
    expect((await asOther(`/api/workflows/tasks/${id}/progress`)).statusCode).toBe(404);
    expect((await asOther(`/api/workflows/projects/${projectId}/task-stages`)).statusCode).toBe(404);
  });

  it('gives the title of a linked message and document only to those who may read them', async () => {
    const channel = async (name: string, isPrivate: boolean) =>
      insert(t.db<{ id: Id }[]>`INSERT INTO chat_channels (org_id, name, kind, created_by) VALUES (${orgId}, ${name}, ${isPrivate ? 'private' : 'public'}, ${starter.id}) RETURNING id`);
    const secret = await channel('secret', true);
    await t.db`INSERT INTO chat_channel_members (channel_id, member_kind, member_id) VALUES (${secret}, 'user', ${starter.id})`;
    const open = await channel('open', false);
    const hidden = await t.services.chat.postMessage({ channelId: secret, author: { kind: 'user', id: starter.id }, body: 'The secret price list' });
    const doc = await t.services.knowledge.write({ scope: { kind: 'user', orgId, userId: starter.id }, type: 'note', title: 'Private notes', body: 'x', author: { kind: 'user', id: starter.id } });
    const probe = await task();
    const runId = await run(probe, 'succeeded', { plan: 'succeeded' });
    const id = await task('Linked', [
      { kind: 'message', channelId: open, messageId: hidden.id },
      { kind: 'knowledge', docId: doc.id },
      { kind: 'workflow_run', runId },
    ]);
    const infoFor = async (as: Person) => taskDetailResponseSchema.parse((await get(`/api/tasks/${id}`, as)).json()).linkInfo;
    const runInfo = { [runId]: { title: 'Delivery', runStatus: 'succeeded', onHold: false } };
    expect(await infoFor(starter)).toEqual({ [hidden.id]: { title: 'The secret price list', author: 'Stan' }, [doc.id]: { title: 'Private notes' }, ...runInfo });
    expect(await infoFor(outsider)).toEqual(runInfo);
    expect(await infoFor(admin)).toEqual(runInfo);
  });
});

describe('a board with many cards', () => {
  it('reads the stages with the same few queries for 1 and for 300 tasks', async () => {
    const { ctx } = workflowsInternals.get(t.services)!;
    const countQueries = async () => {
      const sent = new Set<object>();
      const db = new Proxy(ctx.db, {
        apply(target, self, args) {
          const query = Reflect.apply(target as never, self, args) as Promise<unknown>;
          if (typeof query.then === 'function') {
            const then = query.then.bind(query);
            query.then = ((...handlers: Parameters<typeof then>) => {
              sent.add(query);
              return then(...handlers);
            }) as typeof query.then;
          }
          return query;
        },
      });
      const { stages, allStages } = await projectTaskStages({ ...ctx, db, services: ctx.services }, orgId, projectId);
      return { queries: sent.size, tasks: Object.keys(stages).length, bars: Object.keys(allStages).length };
    };
    await run(await task(), 'running', { plan: 'running' });
    const few = await countQueries();
    await t.db`
      WITH many AS (
        INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, project_id, task_id, status, started_by_kind, started_by_id)
        SELECT ${workflowId}, 1, ${orgId}, ${projectId}, gen_random_uuid(), 'blocked', 'user', ${starter.id} FROM generate_series(1, 300) RETURNING id)
      INSERT INTO workflow_steps (run_id, node_id, node_kind, status) SELECT id, 'gate_plan', 'approval', 'blocked' FROM many`;
    const many = await countQueries();
    expect(many.tasks).toBe(few.tasks + 300);
    expect(many.bars).toBe(few.bars + 300);
    expect(few.queries).toBe(4);
    expect(many.queries).toBe(4);
  });
});
