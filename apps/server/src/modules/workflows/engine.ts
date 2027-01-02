import type { EvidencePack, Id, MergePullRequestResponse, OrgRole, RunPullRequest, StartWorkflowRevisionInput, StartWorkflowRevisionResult, Task, WorkflowGraph } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { advance } from './engine/advance.ts';
import { completeStep, reviewersOf } from './engine/complete.ts';
import { EngineCore } from './engine/core.ts';
import {
  approveGate,
  decideGateAsAgent,
  gateAccess,
  gateCardsForPullRequest,
  gateCardsForTask,
  pollCiGates,
  refreshGate,
  setGateCriterion,
  startGatePolling,
  type GateCardEntry,
} from './engine/gates.ts';
import { cancelRun, onFlowBudgetDecided, retryRun, saveArtifact } from './engine/lifecycle.ts';
import { chooseOption, completeHumanTask, completeStepManually, onTaskChanged, onTaskDeleted, reviewStep, skipReviewer } from './engine/manual.ts';
import { recover } from './engine/recovery.ts';
import { startRevision } from './engine/revision.ts';
import { expireRunnerHolds, resumePayerBlockedStep, resumeRunnerHolds, retryPayerBlockedStep, retryRunnerHold, startRunnerHoldSweep } from './engine/runner-holds.ts';
import { startRun, type StartRunInput } from './engine/start.ts';
import { buildEvidencePack } from './evidence/pack.ts';
import { mergePullRequest, type MergeRequest } from './merge/merge.ts';
import { viewPullRequestsOfRun } from './merge/view.ts';
import type { GraphIndex } from './graph.ts';
import type { RunRow, StepOutcome, StepRow, WorkflowApproval, WorkflowArtifact, WorkflowRunView } from './types.ts';

export { DEFAULT_MAX_ITERATIONS } from './engine/complete.ts';
export type { GateCardEntry } from './engine/gates.ts';
export { startInputs, type StartRunInput } from './engine/start.ts';

type InputOf<F extends (core: EngineCore, input: never) => unknown> = Parameters<F>[1];

export class WorkflowEngine {
  readonly #core: EngineCore;

  constructor(ctx: ModuleContext) {
    this.#core = new EngineCore(ctx);
  }

  idle(): Promise<void> {
    return this.#core.idle();
  }

  close(): Promise<void> {
    return this.#core.close();
  }

  graphFor(workflowId: Id, version: number): Promise<WorkflowGraph> {
    return this.#core.graphFor(workflowId, version);
  }

  view(runId: Id, workflowName?: string, db?: Queryable): Promise<WorkflowRunView | null> {
    return this.#core.view(runId, workflowName, db);
  }

  buildScope(db: Queryable, run: RunRow, latest: StepRow[], idx: GraphIndex, workflowName: string): Promise<Record<string, unknown>> {
    return this.#core.buildScope(db, run, latest, idx, workflowName);
  }

  startRun(input: StartRunInput): Promise<WorkflowRunView> {
    return startRun(this.#core, input);
  }

  advance(runId: Id): Promise<void> {
    return advance(this.#core, runId);
  }

  completeStep(stepId: Id, outcome: StepOutcome): Promise<void> {
    return completeStep(this.#core, stepId, outcome);
  }

  reviewersOf(run: RunRow): Promise<Id[]> {
    return reviewersOf(this.#core, run);
  }

  chooseOption(input: InputOf<typeof chooseOption>): Promise<WorkflowRunView> {
    return chooseOption(this.#core, input);
  }

  startRevision(input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult> {
    return startRevision(this.#core, input);
  }

  approveGate(input: InputOf<typeof approveGate>): Promise<WorkflowRunView> {
    return approveGate(this.#core, input);
  }

  decideGateAsAgent(input: InputOf<typeof decideGateAsAgent>): Promise<WorkflowRunView> {
    return decideGateAsAgent(this.#core, input);
  }

  setGateCriterion(input: InputOf<typeof setGateCriterion>): Promise<WorkflowRunView> {
    return setGateCriterion(this.#core, input);
  }

  async evidencePack(run: RunRow, viewerId: Id | null = null): Promise<EvidencePack | null> {
    return buildEvidencePack(this.#core.ctx, this.#core.ci, run, await this.graphFor(run.workflowId, run.workflowVersion), viewerId);
  }

  pullRequests(run: RunRow, role: OrgRole, skip?: ReadonlySet<Id>): Promise<RunPullRequest[]> {
    return viewPullRequestsOfRun(this.#core, run, role, skip);
  }

  mergePullRequest(input: MergeRequest): Promise<MergePullRequestResponse> {
    return mergePullRequest(this.#core, input);
  }

  refreshGate(input: InputOf<typeof refreshGate>): Promise<WorkflowRunView> {
    return refreshGate(this.#core, input);
  }

  pollCiGates(): Promise<number> {
    return pollCiGates(this.#core);
  }

  startGatePolling(intervalMs: number): void {
    startGatePolling(this.#core, intervalMs);
  }

  gateAccess(approval: WorkflowApproval, run: RunRow, userId: Id): Promise<{ canDecide: boolean; canApprove: boolean; reason: string | null }> {
    return gateAccess(this.#core, approval, run, userId);
  }

  gateCardsForTask(orgId: Id, taskId: Id): Promise<GateCardEntry[]> {
    return gateCardsForTask(this.#core, orgId, taskId);
  }

  gateCardsForPullRequest(orgId: Id, repo: string, number: number): Promise<GateCardEntry[]> {
    return gateCardsForPullRequest(this.#core, orgId, repo, number);
  }

  completeHumanTask(input: InputOf<typeof completeHumanTask>): Promise<WorkflowRunView> {
    return completeHumanTask(this.#core, input);
  }

  completeStepManually(input: InputOf<typeof completeStepManually>): Promise<WorkflowRunView> {
    return completeStepManually(this.#core, input);
  }

  reviewStep(input: InputOf<typeof reviewStep>): Promise<WorkflowRunView> {
    return reviewStep(this.#core, input);
  }

  onTaskChanged(task: Task): Promise<void> {
    return onTaskChanged(this.#core, task);
  }

  onTaskDeleted(taskId: Id): Promise<void> {
    return onTaskDeleted(this.#core, taskId);
  }

  saveArtifact(input: InputOf<typeof saveArtifact>): Promise<WorkflowArtifact> {
    return saveArtifact(this.#core, input);
  }

  cancelRun(input: InputOf<typeof cancelRun>): Promise<WorkflowRunView> {
    return cancelRun(this.#core, input);
  }

  onFlowBudgetDecided(input: InputOf<typeof onFlowBudgetDecided>): Promise<void> {
    return onFlowBudgetDecided(this.#core, input);
  }

  resumeRunnerHolds(device: InputOf<typeof resumeRunnerHolds>): Promise<number> {
    return resumeRunnerHolds(this.#core, device);
  }

  expireRunnerHolds(at?: Date): Promise<number> {
    return expireRunnerHolds(this.#core, at);
  }

  retryRunnerHold(input: InputOf<typeof retryRunnerHold>): Promise<boolean> {
    return retryRunnerHold(this.#core, input);
  }

  startRunnerHoldSweep(intervalMs: number): void {
    startRunnerHoldSweep(this.#core, intervalMs);
  }

  retryPayerBlockedStep(input: InputOf<typeof retryPayerBlockedStep>): Promise<boolean> {
    return retryPayerBlockedStep(this.#core, input);
  }

  resumePayerBlockedStep(input: InputOf<typeof resumePayerBlockedStep>): Promise<boolean> {
    return resumePayerBlockedStep(this.#core, input);
  }

  skipReviewer(input: InputOf<typeof skipReviewer>): Promise<void> {
    return skipReviewer(this.#core, input);
  }

  retryRun(input: InputOf<typeof retryRun>): Promise<WorkflowRunView> {
    return retryRun(this.#core, input);
  }

  recover(): Promise<number> {
    return recover(this.#core);
  }
}
