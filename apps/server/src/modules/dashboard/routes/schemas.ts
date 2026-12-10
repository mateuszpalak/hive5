import { z } from 'zod';
import { INBOX_FILTERS } from '@hive/contracts';

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });
export const MAX_STATE_ITEMS = 200;

const itemRef = z.object({
  id: z.string().min(1).max(300),
  conversationId: z.string().min(1).max(300),
});
export const stateBody = z
  .object({
    items: z.array(itemRef).min(1).max(MAX_STATE_ITEMS),
    read: z.boolean().optional(),
    done: z.boolean().optional(),
    snoozedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .refine((b) => b.read !== undefined || b.done !== undefined || b.snoozedUntil !== undefined, { message: 'No state change' });

export const listQuery = z.object({
  filter: z.enum(INBOX_FILTERS).default('all'),
  projectId: uuid.optional(),
  before: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
