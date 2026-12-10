import { z } from 'zod';
import type { MemoryItem } from '../knowledge.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

export interface MemoriesResponse {
  memories: MemoryItem[];
  canShare?: boolean;
}

export const memoryItemSchema = conforms<MemoryItem>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    owner: z.looseObject({ kind: tolerantEnum(['user', 'agent'], 'user'), id: idSchema }),
    content: z.string(),
    tags: z.array(z.string()),
    createdAt: isoDateSchema,
    visibility: tolerantEnum(['owner', 'team', 'pending'], 'owner').optional(),
    projectId: idSchema.nullable().optional(),
    sourceRunId: idSchema.nullable().optional(),
    pendingFor: idSchema.nullable().optional(),
  }),
);

export const memoriesResponseSchema = conforms<MemoriesResponse>()(z.looseObject({ memories: z.array(memoryItemSchema), canShare: z.boolean().optional() }));

export const memoryResponseSchema = conforms<{ memory: MemoryItem }>()(z.looseObject({ memory: memoryItemSchema }));

export const resolvedMemoryResponseSchema = conforms<{ memory: MemoryItem | null }>()(z.looseObject({ memory: memoryItemSchema.nullable() }));
