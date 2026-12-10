import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export interface ToolRefusalFinish {
  by: { id: Id; name: string } | null;
  at: IsoDate;
  runId: Id | null;
  usedAt: IsoDate | null;
}

export interface ToolRefusal {
  id: Id;
  runId: Id;
  agentId: Id;
  approvalId: Id;
  principalId: Id;
  title: string;
  tool: string | null;
  waitedMs: number;
  refusedAt: IsoDate;
  finish: ToolRefusalFinish | null;
}

export interface RunToolRefusalsResponse {
  refusals: ToolRefusal[];
}

export const approveAndFinishBodySchema = z.strictObject({
  requestId: z.string().trim().min(8).max(120),
});
export type ApproveAndFinishBody = z.infer<typeof approveAndFinishBodySchema>;

export interface ApproveAndFinishResponse {
  refusal: ToolRefusal;
  runId: Id;
}
