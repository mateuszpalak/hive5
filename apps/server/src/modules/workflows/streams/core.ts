import { resolveRunPayer, type Id, type ServerMessageKey } from '@hive/contracts';
import { createKeyedLock, notifyUsers, sm, type ModuleContext } from '../../../sdk.ts';
import type { WorkflowEngine } from '../engine.ts';
import type { PullRequestTracker } from '../results/tracker.ts';
import { advanceStream } from './advance.ts';
import { runIdsOfStreams, streamsWithWork, type StreamRow } from './store.ts';

export interface StreamSpend {
  costUsd: number;
  partial: boolean;
}

type StreamNotice = 'Proposed' | 'PlanFailed' | 'TaskFailed' | 'Budget' | 'Done';

export function streamPayerId(stream: Pick<StreamRow, 'id' | 'createdBy'>): Id {
  return resolveRunPayer({ actingUserId: stream.createdBy, context: { workflowRunId: stream.id } }).userId;
}

export class WorkStreams {
  readonly ctx: ModuleContext;
  readonly engine: WorkflowEngine;
  readonly pullRequests: Pick<PullRequestTracker, 'check'>;
  readonly locks = createKeyedLock();
  readonly #inflight = new Set<Promise<void>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #closed = false;

  constructor(ctx: ModuleContext, engine: WorkflowEngine, pullRequests: Pick<PullRequestTracker, 'check'>) {
    this.ctx = ctx;
    this.engine = engine;
    this.pullRequests = pullRequests;
  }

  queue(streamId: Id): void {
    if (this.#closed) return;
    const work = this.locks
      .run(streamId, () => advanceStream(this, streamId))
      .catch((err: unknown) => this.ctx.log.warn({ err, streamId }, 'advancing a work stream failed; the next sweep tries again'))
      .finally(() => this.#inflight.delete(work));
    this.#inflight.add(work);
  }

  async sweep(): Promise<void> {
    for (const id of await streamsWithWork(this.ctx.db)) this.queue(id);
  }

  start(intervalMs: number): void {
    this.#timer ??= setInterval(() => void this.sweep().catch((err: unknown) => this.ctx.log.warn({ err }, 'work stream sweep failed')), intervalMs);
    this.#timer.unref?.();
  }

  async idle(): Promise<void> {
    while (this.#inflight.size) await Promise.allSettled([...this.#inflight]);
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    await this.idle();
  }

  async changed(stream: Pick<StreamRow, 'id' | 'orgId' | 'projectId'>): Promise<void> {
    await this.ctx.bus.emit('workflow.stream.changed', { orgId: stream.orgId, streamId: stream.id, projectId: stream.projectId }, { audience: { org: stream.orgId } });
  }

  async notify(stream: StreamRow, notice: StreamNotice, title = stream.title): Promise<void> {
    const key: ServerMessageKey = `notify.stream${notice}`;
    await notifyUsers(this.ctx, [streamPayerId(stream)], {
      kind: 'workflow',
      title: sm(key, { title }),
      body: sm(`notify.stream${notice}Body`),
      link: `/workflows/streams/${stream.id}`,
      onlyMembersOf: stream.orgId,
    });
  }

  async spend(stream: StreamRow): Promise<StreamSpend> {
    const runIds = (await runIdsOfStreams(this.ctx.db, [stream])).get(stream.id) ?? [];
    const facts = await this.ctx.services.get('agents').usage.workflowRunFacts(stream.orgId, runIds);
    const usages = [...facts.values()].map((f) => f.usage);
    return { costUsd: usages.reduce((sum, u) => sum + u.costUsd, 0), partial: usages.some((u) => u.costPartial) };
  }
}
