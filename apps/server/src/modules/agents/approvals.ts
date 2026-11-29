import type { Id, StopRuleRef } from '@hive/contracts';
import type { Db, EventBus } from '../../sdk.ts';
import { decideApprovalRow, insertApproval } from './repo.ts';
import type { AgentApproval } from './types.ts';

export interface ApprovalOutcome {
  approved: boolean;
  status: AgentApproval['status'];
  comment: string | null;
  decidedBy: Id | null;
}

interface Waiter {
  approval: AgentApproval;
  resolve: (outcome: ApprovalOutcome) => void;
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
    hooks: { onCreated?: (a: AgentApproval) => Promise<void> | void; signal?: AbortSignal } = {},
  ): Promise<ApprovalOutcome> {
    const approval = await insertApproval(this.#db, input);
    const outcome = new Promise<ApprovalOutcome>((resolve) => this.#waiters.set(approval.id, { approval, resolve }));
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
   * restart by a run that survived it — hive5-core session / device). No events are emitted.
   */
  adopt(approval: AgentApproval, hooks: { signal?: AbortSignal } = {}): Promise<ApprovalOutcome> {
    const existing = this.#waiters.get(approval.id);
    if (existing) this.#waiters.delete(approval.id);
    const outcome = new Promise<ApprovalOutcome>((resolve) => {
      this.#waiters.set(approval.id, {
        approval,
        resolve: (o) => {
          existing?.resolve(o);
          resolve(o);
        },
      });
    });
    const onAbort = () => void this.cancel(approval.id);
    hooks.signal?.addEventListener('abort', onAbort, { once: true });
    if (hooks.signal?.aborted) void this.cancel(approval.id);
    return outcome.finally(() => hooks.signal?.removeEventListener('abort', onAbort));
  }

  /**
   * Forget the in-memory waiters of a run without deciding (the run outlives this process — its
   * approvals stay pending in the database and are adopted again after the restart).
   */
  detachRun(runId: Id): void {
    for (const [id, w] of this.#waiters) if (w.approval.runId === runId) this.#waiters.delete(id);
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
      // already decided elsewhere, or the row vanished — release the waiter anyway
      const w = this.#waiters.get(id);
      if (w) this.#settle({ ...w.approval, status: 'cancelled' });
    }
  }

  async cancelRun(runId: Id): Promise<void> {
    await Promise.all(this.pendingForRun(runId).map((a) => this.cancel(a.id)));
  }

  #settle(row: AgentApproval): void {
    const w = this.#waiters.get(row.id);
    if (!w) return;
    this.#waiters.delete(row.id);
    w.resolve({ approved: row.status === 'approved', status: row.status, comment: row.comment, decidedBy: row.decidedBy });
  }

  async close(): Promise<void> {
    await Promise.all([...this.#waiters.keys()].map((id) => this.cancel(id)));
  }
}
