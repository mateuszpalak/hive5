import { z } from 'zod';
import type { MemoryItem } from '../knowledge.ts';
import { conforms } from '../wire-schema.ts';
import { knowledgeMemorySchema } from './knowledge-docs.ts';

export const resolvedMemoryResponseSchema = conforms<{ memory: MemoryItem | null }>()(z.looseObject({ memory: knowledgeMemorySchema.nullable() }));
