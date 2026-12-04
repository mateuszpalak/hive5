import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';
import { conforms, idSchema, tolerantEnum } from './wire-schema.ts';

/**
 * PLQ-615 (PLQ-604 a2, D66): "Share" an agent run with a person or a channel.
 *
 * The content of a run (prompt, transcript, tools, result, live stream) is for its participants.
 * A share adds one person, or the current readers of one channel, to them. Only the person who
 * started the run (or the executor of a handed-off run) shares and unshares, and both are audited.
 * A run from a DM / group DM is never shared: its content stays with the conversation (D11).
 *
 * - `GET    /api/agents/runs/:runId/shares`            → `RunSharesResponse` (who may read the run's content)
 * - `POST   /api/agents/runs/:runId/shares {userId | channelId}` → `{ share: RunShare }`
 * - `DELETE /api/agents/runs/:runId/shares/:shareId`   → `{ ok: true }`
 */
export interface RunShare {
  id: Id;
  runId: Id;
  /** a person share */
  userId: Id | null;
  /** a channel share: everyone who reads the channel now */
  channelId: Id | null;
  /** the person's display name or the channel's name, when known */
  name: string | null;
  sharedBy: Id | null;
  createdAt: IsoDate;
}

export interface RunSharesResponse {
  shares: RunShare[];
  /** may the viewer share and unshare (the person who started the run, the executor) */
  canShare: boolean;
  /** why the run cannot be shared at all (a DM run stays with its members, D11) */
  blocked: 'direct' | null;
  /** the channel the run answered in, when it can be shared with it ("With this channel") */
  channel: { id: Id; name: string } | null;
}

export const runShareBodySchema = z.union([z.object({ userId: z.string().uuid('Invalid identifier') }).strict(), z.object({ channelId: z.string().uuid('Invalid identifier') }).strict()]);
export type RunShareRequest = z.infer<typeof runShareBodySchema>;

const runShareSchema = conforms<RunShare>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    userId: idSchema.nullable(),
    channelId: idSchema.nullable(),
    name: z.string().max(500).nullable(),
    sharedBy: idSchema.nullable(),
    createdAt: z.string(),
  }),
);

/** `GET /api/agents/runs/:runId/shares` (checked by the web client) */
export const runSharesResponseSchema = conforms<RunSharesResponse>()(
  z.looseObject({
    shares: z.array(runShareSchema),
    canShare: z.boolean(),
    /** an unknown reason from a newer server: treat as blocked */
    blocked: tolerantEnum(['direct'], 'direct').nullable(),
    channel: z.looseObject({ id: idSchema, name: z.string().max(500) }).nullable(),
  }),
);
