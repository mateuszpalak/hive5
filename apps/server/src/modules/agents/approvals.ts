import { approvalRisk, roleAtLeast, type HiveEventType, type Id, type StopRuleRef, type WsServerMessage } from '@hive/contracts';
import type { Db, EventBus, Logger, ModuleContext } from '../../sdk.ts';
import { runChannelId, runParticipants } from './access.ts';
import { decideApprovalRow, getRun, insertApproval } from './repo.ts';
import type { AgentApproval } from './types.ts';

export interface ApprovalOutcome {
  approved: boolean;
  status: AgentApproval['status'];
  comment: string | null;
  decidedBy: Id | null;
  agentMessage?: string;
  approvalId?: Id;
  fullAccess?: true;
}

export function deniedMessage(outcome: ApprovalOutcome): string {
  if (outcome.agentMessage) return outcome.agentMessage;
  if (outcome.comment) return `The user refused: ${outcome.comment}`;
  return outcome.status === 'cancelled' ? 'Run interrupted' : 'The user did not allow this operation.';
}

export interface RefuseWhenUnanswered {
  at: number;
  comment: string;
  agentMessage: string;
  onRefused?: (approval: AgentApproval) => Promise<void> | void;
}

export const APPROVAL_REFUSE_RETRY_MS = 15_000;
export const APPROVAL_REFUSE_MAX_RETRIES = 5;

export const approvalClock = {
  now: (): number => Date.now(),
  schedule(ms: number, fn: () => void): () => void {
    const timer = setTimeout(fn, Math.max(0, ms));
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

export interface ApprovalAudience {
  full: Id[];
  redacted: Id[];
}

export type ApprovalAudienceResolver = (approval: AgentApproval) => Promise<ApprovalAudience>;

export function redactApproval<T extends AgentApproval>(approval: T): T {
  return { ...approval, title: approval.kind === 'tool' ? (approval.tool ?? '') : '', input: null, detail: '', risk: approval.risk ?? approvalRisk(approval) };
}

export function createApprovalAudience(ctx: Pick<ModuleContext, 'db' | 'identity' | 'services'>): ApprovalAudienceResolver {
  return async (approval) => {
    const run = await getRun(ctx.db, approval.runId).catch(() => null);
    const full = runParticipants(run ?? { actingUserId: approval.actingUserId });
    const members = await ctx.identity.listMembers(approval.orgId);
    const inOrg = new Set(members.map((m) => m.userId));
    const deciders = members.filter((m) => roleAtLeast(m.role, 'admin')).map((m) => m.userId);
    const channelId = run ? runChannelId(run) : null;
    const chat = channelId ? ctx.services.optional('chat') : undefined;
    const readers = chat && channelId ? await chat.getChannelUserIds(channelId).catch(() => [] as Id[]) : [];
    const redacted = [...new Set([...deciders, ...readers])].filter((id) => inOrg.has(id) && !full.includes(id));
    return { full, redacted };
  };
}

interface Waiter {
  approval: AgentApproval;
  resolve: (outcome: ApprovalOutcome) => void;
  stopTimer?: () => void;
}

export class ApprovalCenter {
  readonly #db: Db;
  readonly #bus: EventBus;
  readonly #waiters = new Map<Id, Waiter>();
  readonly #audience: ApprovalAudienceResolver;
  readonly #log: Pick<Logger, 'warn' | 'error'> | null;

  constructor(db: Db, bus: EventBus, audience?: ApprovalAudienceResolver, log?: Pick<Logger, 'warn' | 'error'>) {
    this.#db = db;
    this.#bus = bus;
    this.#log = log ?? null;
    this.#audience = audience ?? ((a) => Promise.resolve({ full: [a.actingUserId], redacted: [] }));
  }

  async #announce(type: Extract<HiveEventType, 'agent.approval.requested' | 'agent.approval.decided'>, approval: AgentApproval): Promise<void> {
    const audience = await this.#audience(approval).catch(() => ({ full: [approval.actingUserId], redacted: [] as Id[] }));
    const full = new Set(audience.full);
    await this.#bus.emit(type, { approval }, { audience: { users: [...full] } });
    const redacted = audience.redacted.filter((id) => !full.has(id));
    if (redacted.length === 0) return;
    const frame = { t: 'event', type, payload: { approval: redactApproval(approval) }, ts: new Date().toISOString() } as WsServerMessage;
    await this.#bus.deliver({ users: redacted }, frame);
  }

  pendingForRun(runId: Id): AgentApproval[] {
    return [...this.#waiters.values()].filter((w) => w.approval.runId === runId).map((w) => w.approval);
  }

  async request(
    input: Pick<AgentApproval, 'runId' | 'agentId' | 'orgId' | 'actingUserId' | 'kind' | 'title' | 'detail' | 'tool' | 'input'> & { externalId?: string | null; stopRule?: StopRuleRef | null },
    hooks: { onCreated?: (a: AgentApproval) => Promise<void> | void; signal?: AbortSignal; refuse?: RefuseWhenUnanswered | null } = {},
  ): Promise<ApprovalOutcome> {
    const approval = await insertApproval(this.#db, input);
    const outcome = new Promise<ApprovalOutcome>((resolve) => this.#waiters.set(approval.id, { approval, resolve }));
    this.#armRefusal(approval.id, hooks.refuse);
    const onAbort = () => void this.cancel(approval.id);
    hooks.signal?.addEventListener('abort', onAbort, { once: true });
    if (hooks.signal?.aborted) void this.cancel(approval.id);
    await hooks.onCreated?.(approval);
    if (this.#waiters.has(approval.id)) await this.#announce('agent.approval.requested', approval);
    try {
      return await outcome;
    } finally {
      hooks.signal?.removeEventListener('abort', onAbort);
    }
  }

  adopt(approval: AgentApproval, hooks: { signal?: AbortSignal; refuse?: RefuseWhenUnanswered | null } = {}): Promise<ApprovalOutcome> {
    const existing = this.#waiters.get(approval.id);
    if (existing) {
      existing.stopTimer?.();
      this.#waiters.delete(approval.id);
    }
    const outcome = new Promise<ApprovalOutcome>((resolve) => {
      this.#waiters.set(approval.id, {
        approval,
        resolve: (o) => {
          existing?.resolve(o);
          resolve(o);
        },
      });
    });
    this.#armRefusal(approval.id, hooks.refuse);
    const onAbort = () => void this.cancel(approval.id);
    hooks.signal?.addEventListener('abort', onAbort, { once: true });
    if (hooks.signal?.aborted) void this.cancel(approval.id);
    return outcome.finally(() => hooks.signal?.removeEventListener('abort', onAbort));
  }

  detachRun(runId: Id): void {
    for (const [id, w] of this.#waiters)
      if (w.approval.runId === runId) {
        w.stopTimer?.();
        this.#waiters.delete(id);
      }
  }

  #armRefusal(id: Id, refuse: RefuseWhenUnanswered | null | undefined): void {
    const w = this.#waiters.get(id);
    if (!w || !refuse) return;
    w.stopTimer = approvalClock.schedule(refuse.at - approvalClock.now(), () => void this.#refuseUnanswered(id, w, refuse));
  }

  async #refuseUnanswered(id: Id, w: Waiter, refuse: RefuseWhenUnanswered, attempt = 0): Promise<void> {
    if (this.#waiters.get(id) !== w) return;
    let row: AgentApproval | null;
    try {
      row = await decideApprovalRow(this.#db, id, { status: 'rejected', decidedBy: null, comment: refuse.comment });
    } catch (err) {
      this.#retryRefusal(id, w, refuse, attempt, err);
      return;
    }
    if (!row) return;
    try {
      await refuse.onRefused?.(row);
    } finally {
      this.#settle(row, { agentMessage: refuse.agentMessage });
      await this.#announce('agent.approval.decided', row);
    }
  }

  #retryRefusal(id: Id, w: Waiter, refuse: RefuseWhenUnanswered, attempt: number, err: unknown): void {
    if (this.#waiters.get(id) !== w) return;
    if (attempt >= APPROVAL_REFUSE_MAX_RETRIES) {
      this.#log?.error({ err, approvalId: id, attempts: attempt + 1 }, 'could not refuse an unanswered approval; it stays open for a person');
      return;
    }
    this.#log?.warn({ err, approvalId: id, attempt: attempt + 1 }, 'refusing an unanswered approval failed; retrying');
    w.stopTimer = approvalClock.schedule(APPROVAL_REFUSE_RETRY_MS, () => void this.#refuseUnanswered(id, w, refuse, attempt + 1));
  }

  async decide(id: Id, input: { userId: Id; decision: 'approve' | 'reject'; comment?: string | null }): Promise<AgentApproval | null> {
    const row = await decideApprovalRow(this.#db, id, {
      status: input.decision === 'approve' ? 'approved' : 'rejected',
      decidedBy: input.userId,
      comment: input.comment ?? null,
    });
    if (!row) return null;
    this.#settle(row);
    await this.#announce('agent.approval.decided', row);
    return row;
  }

  async cancel(id: Id): Promise<void> {
    const row = await decideApprovalRow(this.#db, id, { status: 'cancelled', decidedBy: null, comment: null });
    if (row) {
      this.#settle(row);
      await this.#announce('agent.approval.decided', row);
    } else {
      const w = this.#waiters.get(id);
      if (w) this.#settle({ ...w.approval, status: 'cancelled' });
    }
  }

  async cancelRun(runId: Id): Promise<void> {
    await Promise.all(this.pendingForRun(runId).map((a) => this.cancel(a.id)));
  }

  #settle(row: AgentApproval, extra: { agentMessage?: string } = {}): void {
    const w = this.#waiters.get(row.id);
    if (!w) return;
    w.stopTimer?.();
    this.#waiters.delete(row.id);
    w.resolve({ approved: row.status === 'approved', status: row.status, comment: row.comment, decidedBy: row.decidedBy, approvalId: row.id, ...extra });
  }

  async close(): Promise<void> {
    await Promise.all([...this.#waiters.keys()].map((id) => this.cancel(id)));
  }
}
