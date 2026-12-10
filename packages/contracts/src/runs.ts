import type { z } from 'zod';
import type { AuthorModel, ReviewerChoice } from './code-review.ts';
import type { RunPayer } from './payer.ts';
import type { agentRunEventSchema } from './run-events.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { Attachment } from './chat.ts';

export type RunStatus = 'queued' | 'running' | 'blocked' | 'waiting_for_runner' | 'succeeded' | 'failed' | 'cancelled';

export interface AgentRunContext {
  authorModels?: AuthorModel[];
  otherReviewers?: AuthorModel[];
  reviewer?: ReviewerChoice;
  projectId?: Id;
  taskId?: Id;
  workflowRunId?: Id;
  workflowNodeId?: string;
  automationId?: Id;
  channelId?: Id;
  threadId?: Id;
  transcript?: string;
  workspace?: 'task_worktree' | 'none';
  attachments?: Attachment[];
  inlinedAttachmentIds?: Id[];
  idempotencyKey?: string;
  provenance?: RunProvenance;
  runTitle?: string;
  planFirst?: boolean;
  repoId?: Id;
  continuation?: { runId: Id; session: 'same' | 'new' };
  waitForMe?: boolean;
  [key: string]: unknown;
}

export type RunTriggerKind = 'user' | 'schedule' | 'webhook' | 'event' | 'agent' | 'workflow';
export const RUN_TRIGGER_KINDS = ['user', 'schedule', 'webhook', 'event', 'agent', 'workflow'] as const satisfies readonly RunTriggerKind[];

export interface RunProvenance {
  kind: RunTriggerKind;
  actorId?: Id;
  sourceId?: string;
  onBehalfOfOwner: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

export interface AgentRun {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  executorUserId?: Id | null;
  status: RunStatus;
  prompt: string;
  context: AgentRunContext;
  result: string | null;
  error: string | null;
  usage: TokenUsage | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  provenance?: RunProvenance | null;
  payer?: RunPayer;
  projectId?: Id | null;
  privateView?: RunPrivateView;
}

export type RunPrivateView = 'usage' | 'status';

export type AgentRunEvent = z.infer<typeof agentRunEventSchema>;
