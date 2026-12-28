import { describe, expect, it } from 'vitest';
import type { WorkflowGraph, WorkflowNode, WorkflowNodeKind, WorkflowStepStatus } from '@hive/contracts';
import { SERVER_SRC } from '../../../core/config.ts';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { normalizeGraph } from '../graph.ts';
import { TEMPLATES } from '../templates.ts';
import { runThatCounts, stagesOfNodes, taskStages, waitingKindOf, type StageRun, type StageStep, type StagesInput } from './stages.ts';

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}, label = id): WorkflowNode => ({ id, kind, label, position: { x: 0, y: 0 }, config });
const chain = (...nodes: WorkflowNode[]): WorkflowGraph => ({ nodes, edges: nodes.slice(1).map((node, i) => ({ id: `e${i}`, source: nodes[i]!.id, target: node.id })) });
const step = (nodeId: string, status: WorkflowStepStatus, extra: Partial<StageStep> = {}): StageStep => ({ nodeId, nodeKind: 'agent', status, meta: {}, asksPerson: false, ...extra });
const agent = (id: string, agentSlug: string) => n(id, 'agent', { agentSlug });

const delivery = chain(
  n('start', 'start'),
  agent('plan', 'tech-planner'),
  n('gate_plan', 'approval'),
  agent('implement', 'implementer'),
  agent('review', 'code-reviewer'),
  n('review_ok', 'condition'),
  n('tests', 'agent', { agentSlug: 'qa-tester', evidence: { criteria: 'prd' } }),
  n('gate_release', 'approval'),
  n('deploy', 'human_task'),
  n('end', 'end'),
);

const view = (steps: StageStep[], extra: Partial<StagesInput> = {}) => {
  const { stages, current } = taskStages({ graph: delivery, run: { status: 'running' }, steps, pullRequests: [], agentWaits: new Set(), ...extra });
  return { strip: stages.map((s) => `${s.stage}:${s.state}`).join(' '), current: current && `${current.stage}:${current.state}` };
};

const byStage = (graph: WorkflowGraph) => Object.fromEntries(stagesOfNodes(graph));

describe('which stage a node belongs to (D192)', () => {
  it('maps the feature-delivery workflow of the catalog, gates to the work they decide on', () => {
    const file = JSON.parse(readFileSync(join(SERVER_SRC, '../../../catalog/workflows/feature-delivery/0.1.1/workflow.json'), 'utf8')) as unknown;
    expect(byStage(normalizeGraph(file))).toEqual({
      requirements: 'plan',
      gate_requirements: 'plan',
      plan: 'plan',
      gate_plan: 'plan',
      implement: 'build',
      review: 'review',
      tests: 'qa',
      gate_release: 'qa',
      deploy: 'deploy',
    });
  });

  it('every built-in template with an implementer shows a build stage', () => {
    for (const { graph } of TEMPLATES) {
      const implementer = graph.nodes.find((node) => node.config['agentSlug'] === 'implementer');
      if (implementer) expect(stagesOfNodes(graph).get(implementer.id)).toBe('build');
    }
  });

  it('never reads a label, and leaves what it does not know without a stage', () => {
    const graph = chain(
      n('start', 'start'),
      n('a', 'agent', { agentSlug: 'copywriter' }, 'Deploy to production'),
      n('b', 'human_task', {}, 'QA'),
      n('c', 'action', { action: 'slack.post' }, 'Pull request'),
      n('g', 'approval', {}, 'Review'),
      n('end', 'end'),
    );
    expect(byStage(graph)).toEqual({});
  });

  it('knows a pull request action, reviewers and an author step by their settings', () => {
    const graph = chain(
      n('start', 'start'),
      n('x', 'agent', { agentSlug: 'own', reviewers: [{ kind: 'model' }] }),
      n('y', 'agent', { agentSlug: 'own', authorStep: 'x' }),
      n('z', 'action', { action: 'github.create_pr' }),
      n('deploy', 'action', { action: 'http.post' }),
    );
    expect(byStage(graph)).toEqual({ x: 'review', y: 'review', z: 'pr', deploy: 'deploy' });
  });

  it('gives a gate behind steps of different stages no stage, and ignores the way back of a loop', () => {
    const graph: WorkflowGraph = {
      nodes: [n('start', 'start'), agent('build', 'implementer'), agent('review', 'code-reviewer'), agent('qa', 'qa-tester'), n('both', 'approval'), n('first', 'approval')],
      edges: [
        { id: '1', source: 'start', target: 'build' },
        { id: '2', source: 'build', target: 'first' },
        { id: '3', source: 'first', target: 'review' },
        { id: '4', source: 'first', target: 'qa' },
        { id: '5', source: 'review', target: 'both' },
        { id: '6', source: 'qa', target: 'both' },
        { id: '7', source: 'both', target: 'first' },
      ],
    };
    expect(stagesOfNodes(graph).get('both')).toBeUndefined();
    expect(stagesOfNodes(graph).get('first')).toBe('build');
  });
});

describe('the state of a stage (D192)', () => {
  it('leaves out the stages the workflow does not have', () => {
    expect(view([]).strip).toBe('plan:todo build:todo review:todo qa:todo deploy:todo');
    expect(view([]).current).toBeNull();
  });

  it('waits only when a person is needed', () => {
    const planned = [step('plan', 'succeeded')];
    expect(view([...planned, step('gate_plan', 'blocked', { nodeKind: 'approval' })])).toEqual({ strip: 'plan:waiting build:todo review:todo qa:todo deploy:todo', current: 'plan:waiting' });
    expect(view([step('plan', 'running')]).current).toBe('plan:working');
    expect(view([step('plan', 'running')], { agentWaits: new Set(['plan']) }).current).toBe('plan:waiting');
    const forDevice = { runnerHold: { state: 'waiting', deviceId: 'laptop', anyDevice: false, deadline: '2026-12-28T10:00:00.000Z' } };
    const forPerson = { runnerHold: { state: 'blocked', reason: 'timeout' } };
    expect(waitingKindOf(step('plan', 'blocked', { meta: { payerBlocked: 'limit' } }))).toBe('payer');
    expect(waitingKindOf(step('plan', 'blocked', { meta: { flowBudgetParked: true } }))).toBe('budget');
    expect(waitingKindOf(step('plan', 'blocked', { meta: forDevice }))).toBeNull();
    expect(waitingKindOf(step('plan', 'blocked', { meta: forPerson }))).toBe('device');
    expect(waitingKindOf(step('plan', 'needs_review'))).toBe('review');
    expect(waitingKindOf(step('deploy', 'blocked', { nodeKind: 'human_task' }))).toBe('human_task');
    expect(view([step('plan', 'blocked', { meta: forDevice })]).current).toBe('plan:blocked');
  });

  it('is under way between two steps of one stage, and stopped when the run ended there', () => {
    const steps = [step('plan', 'succeeded'), step('gate_plan', 'pending')];
    expect(view(steps).current).toBe('plan:working');
    expect(view(steps, { run: { status: 'cancelled' } }).current).toBe('plan:stopped');
  });

  it('tells a failure from a cancelled run', () => {
    const steps = [step('plan', 'succeeded'), step('gate_plan', 'succeeded'), step('implement', 'failed')];
    expect(view(steps, { run: { status: 'failed' } }).current).toBe('build:failed');
    expect(view(steps, { run: { status: 'cancelled' } }).current).toBe('build:stopped');
  });

  it('adds the pull request that Hive5 recorded, and its state wins over the step', () => {
    const steps = [step('plan', 'succeeded'), step('gate_plan', 'succeeded'), step('implement', 'succeeded')];
    expect(view(steps, { pullRequests: ['open'] })).toEqual({ strip: 'plan:done build:done review:todo qa:todo pr:open deploy:todo', current: 'pr:open' });
    expect(view(steps, { pullRequests: ['closed', 'merged'] }).current).toBe('pr:done');
    expect(view(steps, { pullRequests: ['closed'] }).current).toBe('pr:closed');
    expect(view([...steps, step('review', 'running')], { pullRequests: ['open'] }).current).toBe('review:working');
  });

  it('names no stage when a step without one needs attention', () => {
    const graph = chain(n('start', 'start'), agent('plan', 'tech-planner'), n('sign', 'human_task'));
    const { current } = taskStages({
      graph,
      run: { status: 'blocked' },
      steps: [step('plan', 'succeeded'), step('sign', 'blocked', { nodeKind: 'human_task' })],
      pullRequests: [],
      agentWaits: new Set(),
    });
    expect(current).toEqual({ stage: null, state: 'waiting' });
  });
});

describe('which run counts (D192)', () => {
  const run = (id: string, startedAt: string, status: StageRun['status'], flowId = id): StageRun => ({ id, flowId, startedAt, status });

  it('takes the newest revision, but not a cancelled one', () => {
    expect(runThatCounts([run('a', '2026-12-01', 'succeeded', 'f'), run('b', '2026-12-02', 'running', 'f')])?.id).toBe('b');
    expect(runThatCounts([run('a', '2026-12-01', 'succeeded', 'f'), run('b', '2026-12-02', 'cancelled', 'f')])?.id).toBe('a');
  });

  it('prefers an active flow, then the newest one that was not cancelled', () => {
    expect(runThatCounts([run('a', '2026-12-01', 'blocked'), run('b', '2026-12-02', 'succeeded')])?.id).toBe('a');
    expect(runThatCounts([run('a', '2026-12-01', 'failed'), run('b', '2026-12-02', 'succeeded'), run('c', '2026-12-03', 'cancelled')])?.id).toBe('b');
    expect(runThatCounts([])).toBeNull();
  });
});
