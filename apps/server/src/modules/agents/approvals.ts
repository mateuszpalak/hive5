import type { Id, StopRuleRef } from '@hive/contracts';
import type { Db, EventBus } from '../../sdk.ts';
import { decideApprovalRow, insertApproval } from './repo.ts';
import type { AgentApproval } from './types.ts';

export interface ApprovalOutcome {
  approved: boolean;
  status: AgentApproval['status'];
  comment: string | null;
  decidedBy: Id | null;
  /**
   * PLQ-561 part 8: what the agent is told instead of the default "The user refused…" text
   * (a call refused because nobody answered in time)
   */
  agentMessage?: string;
}

/**
 * PLQ-561 part 8 (D57 answer c): refuse the approval when nobody answered it by `at` (epoch ms).
 * Only narrows: the approval is rejected (`decided_by` NULL), never approved. A person's answer
 * that lands first wins (the row is decided only while it is still pending).
 */
export interface RefuseWhenUnanswered {
  at: number;
  /** stored on the approval (the reason people read) */
  comment: string;
  /** what the agent is told */
  agentMessage: string;
  /** runs after the row was refused and before the waiting call returns (record, report) */
  onRefused?: (approval: AgentApproval) => Promise<void> | void;
}

/** The timer of `RefuseWhenUnanswered` (tests swap it for a fake clock). */
export const approvalClock = {
  now: (): number => Date.now(),
  schedule(ms: number, fn: () => void): () => void {
    const timer = setTimeout(fn, Math.max(0, ms));
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

interface Waiter {
  approval: AgentApproval;
  resolve: (outcome: ApprovalOutcome) => void;
  /** clears the refusal timer, if any */
  stopTimer?: () => void;
}

/**
 * Human approvals requested by running agents (tool calls in `ask_first` mode and the
 * `request_approval` tool). Persisted in agent_approvals; the waiting promise lives in memory for
 * the lifetime of the run.
 */
export class ApprovalCenter {
  readonly #db: Db;
  readonly #bus: EventBus;
  readonly #waiters = new Map<Id, Waiter>();

  constructor(db: Db, bus: EventBus) {
    this.#db = db;
    this.#bus = bus;
  }

  pendingForRun(runId: Id): AgentApproval[] {
    return [...this.#waiters.values()].filter((w) => w.approval.runId === runId).map((w) => w.approval);
  }

  /** Create an approval request; `onCreated` runs before waiting (emit events, set status). */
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
    // run status first, so observers of the event already see the agent as blocked
    await hooks.onCreated?.(approval);
    await this.#bus.emit('agent.approval.requested', { approval }, { audience: { org: approval.orgId } });
    try {
      return await outcome;
    } finally {
      hooks.signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Wait again for an approval that is still pending in the database (asked before a server
   * restart by a run that survived it, hive5-core session / device). No events are emitted.
   */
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

  /**
   * Forget the in-memory waiters of a run without deciding (the run outlives this process; its
   * approvals stay pending in the database and are adopted again after the restart).
   */
  detachRun(runId: Id): void {
    for (const [id, w] of this.#waiters)
      if (w.approval.runId === runId) {
        w.stopTimer?.();
        this.#waiters.delete(id);
      }
  }

  /** PLQ-561 part 8: start the "refuse when unanswered" timer of a waiting approval. */
  #armRefusal(id: Id, refuse: RefuseWhenUnanswered | null | undefined): void {
    const w = this.#waiters.get(id);
    if (!w || !refuse) return;
    w.stopTimer = approvalClock.schedule(refuse.at - approvalClock.now(), () => void this.#refuseUnanswered(id, refuse));
  }

  async #refuseUnanswered(id: Id, refuse: RefuseWhenUnanswered): Promise<void> {
    // decided only while still pending: a person who answered first wins
    const row = await decideApprovalRow(this.#db, id, { status: 'rejected', decidedBy: null, comment: refuse.comment }).catch(() => null);
    if (!row) return;
    try {
      await refuse.onRefused?.(row);
    } finally {
      this.#settle(row, { agentMessage: refuse.agentMessage });
      await this.#bus.emit('agent.approval.decided', { approval: row }, { audience: { org: row.orgId } });
    }
  }

  /** Record a human decision. Returns null when the approval is not pending anymore. */
  async decide(id: Id, input: { userId: Id; decision: 'approve' | 'reject'; comment?: string | null }): Promise<AgentApproval | null> {
    const row = await decideApprovalRow(this.#db, id, {
      status: input.decision === 'approve' ? 'approved' : 'rejected',
      decidedBy: input.userId,
      comment: input.comment ?? null,
    });
    if (!row) return null;
    this.#settle(row);
    await this.#bus.emit('agent.approval.decided', { approval: row }, { audience: { org: row.orgId } });
    return row;
  }

  async cancel(id: Id): Promise<void> {
    const row = await decideApprovalRow(this.#db, id, { status: 'cancelled', decidedBy: null, comment: null });
    if (row) {
      this.#settle(row);
      await this.#bus.emit('agent.approval.decided', { approval: row }, { audience: { org: row.orgId } });
    } else {
      // already decided elsewhere, or the row vanished: release the waiter anyway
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
    w.resolve({ approved: row.status === 'approved', status: row.status, comment: row.comment, decidedBy: row.decidedBy, ...extra });
  }

  async close(): Promise<void> {
    await Promise.all([...this.#waiters.keys()].map((id) => this.cancel(id)));
  }
}
