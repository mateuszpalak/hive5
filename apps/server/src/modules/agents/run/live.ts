import type {
  AgentRunContext,
  AgentRunEvent,
  AgentRunHandle,
  AgentRunResult,
  FlowBudgetStop,
  Id,
  LimitPauseWindow,
  ReviewerChoice,
  RunnerExecution,
  RunPlan,
  RunPlanPhase,
  RunStatus,
} from '@hive/contracts';
import type { AgentDetails } from '../types.ts';

export function withRunModel(stored: AgentDetails, run: { provider: string; model: string | null; context: Pick<AgentRunContext, 'readOnly'> }): AgentDetails {
  const { readOnly } = run.context;
  const agent = readOnly ? { ...stored, permissions: 'read_only' as const } : stored;
  if (agent.provider === run.provider && (run.model === null || agent.model === run.model)) return agent;
  return { ...agent, provider: run.provider || agent.provider, model: run.model ?? (agent.provider === run.provider ? agent.model : '') };
}

export class LiveRun implements AgentRunHandle {
  readonly runId: Id;
  readonly agentId: Id;
  readonly orgId: Id;
  readonly actingUserId: Id;
  readonly executorUserId: Id;
  readonly provider?: string;
  readonly model?: string | null;
  reviewer?: ReviewerChoice;
  readonly abort = new AbortController();
  readonly done: Promise<AgentRunResult>;
  readonly #buffer: AgentRunEvent[] = [];
  readonly #listeners = new Set<(e: AgentRunEvent) => void>();
  readonly #waiters = new Set<() => void>();
  #finished = false;
  #resolve!: (r: AgentRunResult) => void;
  status: RunStatus = 'queued';
  startedAt = Date.now();
  blocked = 0;
  execution: RunnerExecution | null = null;
  cancelReason: string | null = null;
  cancelledWhileWaiting = false;
  limitHit: LimitPauseWindow | null = null;
  limitPausing: LimitPauseWindow | null = null;
  parked = false;
  limitOverride = false;
  limitCheckedAt = 0;
  flowPausing: { flowId: Id; stop: FlowBudgetStop } | null = null;
  flowChecking = false;
  noFlow = false;
  resumeSessionId: string | null = null;
  executionKey: string | null = null;
  readOnly = false;
  planPhase: RunPlanPhase | null = null;
  planSubmitted: Pick<RunPlan, 'markdown' | 'source'> | null = null;
  ending: Promise<void> | null = null;
  statusWrites: Promise<void> = Promise.resolve();

  constructor(input: { runId: Id; agentId: Id; orgId: Id; actingUserId: Id; executorUserId?: Id | null; provider?: string; model?: string | null }) {
    this.runId = input.runId;
    if (input.provider !== undefined) this.provider = input.provider;
    if (input.model !== undefined) this.model = input.model;
    this.agentId = input.agentId;
    this.orgId = input.orgId;
    this.actingUserId = input.actingUserId;
    this.executorUserId = input.executorUserId ?? input.actingUserId;
    this.done = new Promise((resolve) => (this.#resolve = resolve));
  }

  get finished(): boolean {
    return this.#finished;
  }

  acceptsStatus(status: RunStatus): boolean {
    if (this.#finished || this.ending) return false;
    return !this.parked || status === 'blocked';
  }

  push(event: AgentRunEvent): void {
    this.#buffer.push(event);
    for (const l of this.#listeners) {
      try {
        l(event);
      } catch {}
    }
    this.#wakeAll();
  }

  #wakeAll(): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const w of waiters) w();
  }

  finish(result: AgentRunResult): void {
    this.#finished = true;
    this.status = result.status;
    this.#wakeAll();
    this.#resolve(result);
  }

  onEvent(listener: (event: AgentRunEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get events(): AsyncIterable<AgentRunEvent> {
    return { [Symbol.asyncIterator]: () => this.#replay() };
  }

  async *#replay(): AsyncGenerator<AgentRunEvent> {
    let i = 0;
    while (true) {
      while (i < this.#buffer.length) yield this.#buffer[i++]!;
      if (this.#finished) return;
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  async cancel(reason?: string): Promise<void> {
    if (this.#finished) return;
    this.cancelReason = reason ?? 'Cancelled';
    this.abort.abort();
    await this.execution?.interrupt(this.cancelReason).catch(() => {});
  }
}
