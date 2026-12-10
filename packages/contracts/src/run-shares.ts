import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, tolerantEnum } from './wire-schema.ts';

export interface RunShare {
  id: Id;
  runId: Id;
  userId: Id | null;
  channelId: Id | null;
  name: string | null;
  sharedBy: Id | null;
  createdAt: IsoDate;
}

export interface RunSharesResponse {
  shares: RunShare[];
  canShare: boolean;
  blocked: 'direct' | null;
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

export const runSharesResponseSchema = conforms<RunSharesResponse>()(
  z.looseObject({
    shares: z.array(runShareSchema),
    canShare: z.boolean(),
    blocked: tolerantEnum(['direct'], 'direct').nullable(),
    channel: z.looseObject({ id: idSchema, name: z.string().max(500) }).nullable(),
  }),
);

export const runShareResponseSchema = conforms<{ share: RunShare }>()(z.looseObject({ share: runShareSchema }));
