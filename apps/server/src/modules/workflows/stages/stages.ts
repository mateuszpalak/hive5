import {
  isRecord,
  parsePayerBlock,
  TASK_STAGES,
  type Id,
  type IsoDate,
  type JsonObject,
  type PullRequestState,
  type TaskCurrentStage,
  type TaskStage,
  type TaskStageState,
  type TaskStageView,
  type TaskWaitingKind,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowRunStatus,
  type WorkflowStepStatus,
} from '@hive/contracts';
import { evidenceCriteriaName } from '../evidence/config.ts';
import { decodeRunnerHold } from '../executors/runner-hold.ts';
import { indexGraph, type GraphIndex } from '../graph.ts';
import { CREATE_PULL_REQUEST_ACTION } from '../results/recording.ts';

const DEPLOY_NODE_ID = 'deploy';

const STAGE_OF_AGENT: ReadonlyMap<string, TaskStage> = new Map([
  ['product-discovery', 'plan'],
  ['tech-planner', 'plan'],
  ['bug-triager', 'plan'],
  ['implementer', 'build'],
  ['code-reviewer', 'review'],
  ['qa-tester', 'qa'],
]);

export interface StageStep {
  nodeId: string;
  nodeKind: string;
  status: WorkflowStepStatus;
  meta: JsonObject;
  asksPerson: boolean;
}

export interface StageRun {
  id: Id;
  flowId: Id;
  status: WorkflowRunStatus;
  startedAt: IsoDate;
}

const isActive = (status: WorkflowRunStatus) => status === 'pending' || status === 'running' || status === 'blocked';

function reviewsOtherWork(config: JsonObject): boolean {
  const { reviewers, authorStep } = config;
  return (Array.isArray(reviewers) && reviewers.length > 0) || (typeof authorStep === 'string' && authorStep !== '');
}

function stageOfWork(node: WorkflowNode): TaskStage | null {
  if (node.kind === 'agent') {
    if (evidenceCriteriaName(node)) return 'qa';
    if (reviewsOtherWork(node.config)) return 'review';
    const slug = node.config['agentSlug'];
    return typeof slug === 'string' ? (STAGE_OF_AGENT.get(slug) ?? null) : null;
  }
  if (node.kind === 'action' && node.config['action'] === CREATE_PULL_REQUEST_ACTION) return 'pr';
  return (node.kind === 'action' || node.kind === 'human_task') && node.id === DEPLOY_NODE_ID ? 'deploy' : null;
}

const LOOKS_BACK: ReadonlySet<string> = new Set(['approval', 'decision', 'condition']);

function stageBefore(idx: GraphIndex, nodeId: string): TaskStage | null {
  const found = new Set<TaskStage | null>();
  const seen = new Set([nodeId]);
  const queue = [nodeId];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    for (const edge of idx.incoming.get(id) ?? []) {
      if (idx.backEdges.has(edge.id) || seen.has(edge.source)) continue;
      seen.add(edge.source);
      const node = idx.nodes.get(edge.source);
      if (!node || node.kind === 'start') continue;
      if (LOOKS_BACK.has(node.kind)) queue.push(node.id);
      else found.add(stageOfWork(node));
    }
  }
  const [only] = found;
  return found.size === 1 && only ? only : null;
}

const stagesCache = new WeakMap<WorkflowGraph, ReadonlyMap<string, TaskStage>>();

export function stagesOfNodes(graph: WorkflowGraph): ReadonlyMap<string, TaskStage> {
  const cached = stagesCache.get(graph);
  if (cached) return cached;
  const idx = indexGraph(graph);
  const stages = new Map<string, TaskStage>();
  for (const node of graph.nodes) {
    const stage = node.kind === 'approval' || node.kind === 'decision' ? stageBefore(idx, node.id) : stageOfWork(node);
    if (stage) stages.set(node.id, stage);
  }
  stagesCache.set(graph, stages);
  return stages;
}

export function waitingKindOf(step: StageStep): TaskWaitingKind | null {
  if (step.status === 'needs_review') return 'review';
  if (step.nodeKind === 'human_task' && step.status === 'running') return 'human_task';
  if (step.status !== 'blocked') return null;
  if (step.nodeKind === 'approval') return 'gate';
  if (step.nodeKind === 'human_task') return 'human_task';
  if (step.nodeKind === 'decision' && step.asksPerson) return 'decision';
  if (parsePayerBlock(step.meta)) return 'payer';
  if (step.meta['flowBudgetParked'] === true) return 'budget';
  if (isRecord(step.meta['runnerHold'])) return decodeRunnerHold(step.meta['runnerHold'])?.state === 'blocked' ? 'device' : null;
  return step.asksPerson ? 'decision' : null;
}

type StepSignal = 'todo' | 'working' | 'waiting' | 'blocked' | 'failed' | 'stopped' | 'done' | 'skipped';

function signalOf(step: StageStep, run: WorkflowRunStatus, agentWaits: ReadonlySet<string>): StepSignal {
  if (isActive(run) && (waitingKindOf(step) || (step.status === 'running' && agentWaits.has(step.nodeId)))) return 'waiting';
  switch (step.status) {
    case 'pending':
      return 'todo';
    case 'running':
      return isActive(run) ? 'working' : 'stopped';
    case 'blocked':
    case 'needs_review':
      return isActive(run) ? 'blocked' : 'stopped';
    case 'failed':
      return run === 'cancelled' ? 'stopped' : 'failed';
    case 'succeeded':
      return 'done';
    case 'skipped':
      return 'skipped';
  }
}

function combine(signals: StepSignal[], run: WorkflowRunStatus): StepSignal {
  const has = new Set(signals);
  for (const s of ['waiting', 'failed', 'stopped', 'blocked', 'working'] as const) if (has.has(s)) return s;
  if (has.has('done') && has.has('todo') && run !== 'succeeded') return isActive(run) ? 'working' : 'stopped';
  if (has.has('done')) return 'done';
  return has.has('todo') || !has.size ? 'todo' : 'skipped';
}

function pullRequestState(states: readonly PullRequestState[]): TaskStageState | null {
  if (states.includes('open')) return 'open';
  if (states.includes('merged')) return 'done';
  return states.length ? 'closed' : null;
}

export interface StagesInput {
  graph: WorkflowGraph;
  run: Pick<StageRun, 'status'>;
  steps: readonly StageStep[];
  pullRequests: readonly PullRequestState[];
  agentWaits: ReadonlySet<string>;
}

const ATTENTION = ['waiting', 'failed', 'blocked', 'working'] as const;
const ENDED: ReadonlySet<TaskStageState> = new Set(['done', 'closed', 'stopped']);

function currentOf(stages: TaskStageView[], unmapped: StepSignal[]): TaskCurrentStage | null {
  for (const state of ATTENTION) {
    const mapped = stages.find((s) => s.state === state);
    if (mapped) return mapped;
    if (unmapped.includes(state)) return { stage: null, state };
  }
  return stages.find((s) => s.state === 'open') ?? stages.findLast((s) => ENDED.has(s.state)) ?? null;
}

export function taskStages({ graph, run, steps, pullRequests, agentWaits }: StagesInput): { stages: TaskStageView[]; current: TaskCurrentStage | null } {
  const stageOf = stagesOfNodes(graph);
  const signals = new Map(steps.map((s) => [s.nodeId, signalOf(s, run.status, agentWaits)]));
  const grouped = new Map<TaskStage, StepSignal[]>();
  for (const [nodeId, stage] of stageOf) grouped.set(stage, [...(grouped.get(stage) ?? []), signals.get(nodeId) ?? 'todo']);
  const recorded = pullRequestState(pullRequests);
  const stages = TASK_STAGES.flatMap((stage): TaskStageView[] => {
    if (stage === 'pr' && recorded) return [{ stage, state: recorded }];
    const own = grouped.get(stage);
    return own ? [{ stage, state: combine(own, run.status) }] : [];
  });
  const unmapped = [...signals].filter(([nodeId]) => !stageOf.has(nodeId)).map(([, signal]) => signal);
  return { stages, current: currentOf(stages, unmapped) };
}

const newestFirst = (a: StageRun, b: StageRun) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0);
const rank = (run: StageRun) => (isActive(run.status) ? 0 : run.status === 'cancelled' ? 2 : 1);

export function runThatCounts<R extends StageRun>(runs: readonly R[]): R | null {
  const flows = new Map<Id, R[]>();
  for (const run of runs.toSorted(newestFirst)) flows.set(run.flowId, [...(flows.get(run.flowId) ?? []), run]);
  const latest = [...flows.values()].map((flow) => flow.find((r) => r.status !== 'cancelled') ?? flow[0]!);
  return latest.toSorted((a, b) => rank(a) - rank(b) || newestFirst(a, b))[0] ?? null;
}
