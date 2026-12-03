import { z } from 'zod';
import type { Id, IsoDate, ProviderLimits } from './domain.ts';

/**
 * PLAN §5a: shared Claude limits in the team and handing work off to someone with free limits.
 *
 *  - every member decides who sees their limits (nobody / selected people / the whole org) and
 *    whether they accept handoff requests (optionally auto-accepting from chosen people while
 *    enough of their 5-hour window is free);
 *  - "Hand off…" asks another member to execute an agent turn on THEIR Claude account (and
 *    optionally their device): the run keeps `actingUserId` = requester and gets
 *    `executorUserId` = executor.
 */

export type LimitVisibility = 'nobody' | 'selected' | 'org';

export interface TeamSettings {
  visibility: LimitVisibility;
  /** visibility 'selected': who may see my limits */
  selectedUserIds: Id[];
  /** do I accept handoff requests at all */
  acceptsRequests: boolean;
  /** requests from these people are accepted without asking … */
  autoAcceptFrom: Id[];
  /** … while at least this much (%) of my 5-hour window is free (null = any) */
  autoAcceptMinFree5h: number | null;
  /** cap of turns for auto-accepted work (null = the agent default) */
  autoAcceptMaxTurns: number | null;
  /** where auto-accepted work runs: server | my-device | device:<id> */
  defaultRunner: string;
}

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  visibility: 'nobody',
  selectedUserIds: [],
  acceptsRequests: false,
  autoAcceptFrom: [],
  autoAcceptMinFree5h: 50,
  autoAcceptMaxTurns: null,
  // D60 (PLQ-573): the executor's own devices (preferred first); no device choice by default
  defaultRunner: 'my-device',
};

const runnerTarget = z
  .string()
  .trim()
  .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>');

export const teamSettingsBodySchema = z.object({
  visibility: z.enum(['nobody', 'selected', 'org']).optional(),
  selectedUserIds: z.array(z.string().uuid()).max(200).optional(),
  acceptsRequests: z.boolean().optional(),
  autoAcceptFrom: z.array(z.string().uuid()).max(200).optional(),
  autoAcceptMinFree5h: z.number().int().min(0).max(100).nullable().optional(),
  autoAcceptMaxTurns: z.number().int().min(1).max(200).nullable().optional(),
  defaultRunner: runnerTarget.optional(),
});
export type TeamSettingsBody = z.infer<typeof teamSettingsBodySchema>;

export interface TeamMemberDevice {
  id: Id;
  name: string;
  online: boolean;
}

/** One row of "Team limits". */
export interface TeamMemberLimits {
  userId: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  /** the viewer themself */
  me: boolean;
  /** last known limits (null = never read / no account connected) */
  limits: ProviderLimits | null;
  /** 5-hour window */
  fiveHour: { usedPercent: number | null; resetsAt: IsoDate | null } | null;
  /** 7-day window */
  sevenDay: { usedPercent: number | null; resetsAt: IsoDate | null } | null;
  /** free share of the 5-hour window (100 - used), null when unknown: sort key */
  available: number | null;
  acceptsRequests: boolean;
  /** requests from the viewer are accepted automatically right now */
  autoAcceptsViewer: boolean;
  devices: TeamMemberDevice[];
  online: boolean;
}

export interface TeamLimitsResponse {
  members: TeamMemberLimits[];
  /** best candidate for a handoff (most free limit among those who accept requests) */
  suggestedUserId: Id | null;
}

export type HandoffStatus = 'pending' | 'accepted' | 'running' | 'done' | 'failed' | 'rejected' | 'cancelled' | 'expired';

export type HandoffSourceKind = 'task' | 'run' | 'workflow_step' | 'chat' | 'manual';

export interface HandoffSource {
  kind: HandoffSourceKind;
  /** task id / run id / workflow run id / message id */
  id?: Id;
  /** workflow step */
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM / group DM the chat answer goes back to (null / absent = the main tab) */
  conversationId?: Id | null;
  title: string;
  link?: string;
}

export interface Handoff {
  id: Id;
  orgId: Id;
  requesterId: Id;
  requesterName: string;
  executorId: Id;
  executorName: string;
  agentId: Id | null;
  agentName: string | null;
  prompt: string;
  source: HandoffSource;
  /** shown to the executor: what the work roughly is (e.g. "about 10 turns, PR review") */
  estimate: string;
  maxTurns: number | null;
  maxMinutes: number | null;
  /** chosen by the executor when accepting */
  runnerTarget: string | null;
  status: HandoffStatus;
  autoAccepted: boolean;
  comment: string | null;
  runId: Id | null;
  /** tokens / cost of the run (audit: how much was used) */
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  expiresAt: IsoDate;
}

export const createHandoffBodySchema = z.object({
  executorId: z.string().uuid(),
  /** agent to run; required for task / chat / manual (a run source uses the run's agent) */
  agentId: z.string().uuid().optional(),
  /** extra instruction / the prompt (runs: defaults to the original prompt) */
  prompt: z.string().trim().max(100_000).optional(),
  source: z.object({
    kind: z.enum(['task', 'run', 'workflow_step', 'chat', 'manual']),
    id: z.string().uuid().optional(),
    nodeId: z.string().trim().max(200).optional(),
    channelId: z.string().uuid().optional(),
    threadId: z.string().uuid().nullable().optional(),
    conversationId: z.string().uuid().nullable().optional(),
    title: z.string().trim().max(300).optional(),
  }),
  estimate: z.string().trim().max(500).default(''),
  maxTurns: z.number().int().min(1).max(200).nullable().optional(),
  maxMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .nullable()
    .optional(),
});
export type CreateHandoffBody = z.input<typeof createHandoffBodySchema>;

export const decideHandoffBodySchema = z.object({
  decision: z.enum(['accept', 'reject']),
  /** accept: where to run (default: my settings' defaultRunner) */
  runnerTarget: runnerTarget.optional(),
  maxTurns: z.number().int().min(1).max(200).nullable().optional(),
  comment: z.string().trim().max(2000).optional(),
});
export type DecideHandoffBody = z.input<typeof decideHandoffBodySchema>;

export interface TeamService {
  /** may `viewerId` see `userId`'s limits? */
  canSeeLimits(orgId: Id, viewerId: Id, userId: Id): Promise<boolean>;
  /** "Team limits" as the viewer sees it */
  limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse>;
  /** pending handoff requests addressed to the user (dashboard) */
  pendingFor(orgId: Id, userId: Id): Promise<Handoff[]>;
}
