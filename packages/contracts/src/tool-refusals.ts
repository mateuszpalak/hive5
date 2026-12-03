import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-561 part 8 (D57 answer c): "refuse after 15 minutes and continue" for tool approvals.
 *
 * In a decide-and-report run whose settings say `toolApprovalPolicy: 'refuse_after_15m'`, a tool
 * approval nobody answered within `TOOL_APPROVAL_REFUSE_AFTER_MS` is **refused** (never approved,
 * D5): the agent is told nobody was available and looks for another way. Stop rules (D33, D58)
 * are never refused this way: they keep waiting for a person.
 *
 * Each such refusal is a `ToolRefusal`, shown on the run page with "Approve and finish": a next
 * turn of the same provider session, started by and paid by the person who clicks (D9), app
 * session only, where exactly that call (same tool, same input) is allowed **once**. The first
 * click wins; another click gets 409. When the session cannot be continued (gone, reset, or on
 * another person's account) the click is refused with that reason and nothing else happens.
 */

/** the person who clicked "Approve and finish" and the turn it started */
export interface ToolRefusalFinish {
  by: { id: Id; name: string } | null;
  at: IsoDate;
  /** the follow-up run where the call is allowed once */
  runId: Id | null;
  /** when that one allowed use happened (null: not yet, or the agent did not repeat the call) */
  usedAt: IsoDate | null;
}

export interface ToolRefusal {
  id: Id;
  runId: Id;
  agentId: Id;
  approvalId: Id;
  /** the person the run asked (who may click "Approve and finish", besides an admin) */
  principalId: Id;
  /** the approval's title and tool (agent output: show as data) */
  title: string;
  tool: string | null;
  waitedMs: number;
  refusedAt: IsoDate;
  finish: ToolRefusalFinish | null;
}

/** `GET /api/agents/runs/:runId/tool-refusals` */
export interface RunToolRefusalsResponse {
  refusals: ToolRefusal[];
}

/** `POST /api/agents/tool-refusals/:refusalId/finish`: the click's key makes a retry idempotent */
export const approveAndFinishBodySchema = z.strictObject({
  requestId: z.string().trim().min(8).max(120),
});
export type ApproveAndFinishBody = z.infer<typeof approveAndFinishBodySchema>;

export interface ApproveAndFinishResponse {
  refusal: ToolRefusal;
  /** the follow-up run (the same session's next turn) */
  runId: Id;
}
