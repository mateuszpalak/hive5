import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { ProviderLimits } from './providers.ts';

export type LimitVisibility = 'nobody' | 'selected' | 'org';

export interface TeamSettings {
  visibility: LimitVisibility;
  selectedUserIds: Id[];
  acceptsRequests: boolean;
  autoAcceptFrom: Id[];
  autoAcceptMinFree5h: number | null;
  autoAcceptMaxTurns: number | null;
  defaultRunner: string;
}

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  visibility: 'nobody',
  selectedUserIds: [],
  acceptsRequests: false,
  autoAcceptFrom: [],
  autoAcceptMinFree5h: 50,
  autoAcceptMaxTurns: null,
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

export interface TeamMemberLimits {
  userId: Id;
  name: string;
  email: string;
  avatarUrl: string | null;
  me: boolean;
  limits: ProviderLimits | null;
  fiveHour: { usedPercent: number | null; resetsAt: IsoDate | null } | null;
  sevenDay: { usedPercent: number | null; resetsAt: IsoDate | null } | null;
  available: number | null;
  acceptsRequests: boolean;
  autoAcceptsViewer: boolean;
  devices: TeamMemberDevice[];
  online: boolean;
}

export interface TeamLimitsResponse {
  members: TeamMemberLimits[];
  suggestedUserId: Id | null;
}

export type HandoffStatus = 'pending' | 'accepted' | 'running' | 'done' | 'failed' | 'rejected' | 'cancelled' | 'expired';

export type HandoffSourceKind = 'task' | 'run' | 'workflow_step' | 'chat' | 'manual';

export interface HandoffSource {
  kind: HandoffSourceKind;
  id?: Id;
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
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
  estimate: string;
  maxTurns: number | null;
  maxMinutes: number | null;
  runnerTarget: string | null;
  status: HandoffStatus;
  autoAccepted: boolean;
  comment: string | null;
  runId: Id | null;
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  expiresAt: IsoDate;
}

export const createHandoffBodySchema = z.object({
  executorId: z.string().uuid(),
  agentId: z.string().uuid().optional(),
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
  runnerTarget: runnerTarget.optional(),
  maxTurns: z.number().int().min(1).max(200).nullable().optional(),
  comment: z.string().trim().max(2000).optional(),
});
export type DecideHandoffBody = z.input<typeof decideHandoffBodySchema>;

export interface TeamService {
  canSeeLimits(orgId: Id, viewerId: Id, userId: Id): Promise<boolean>;
  limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse>;
  pendingFor(orgId: Id, userId: Id): Promise<Handoff[]>;
}
