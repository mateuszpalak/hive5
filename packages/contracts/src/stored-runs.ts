import { z } from 'zod';
import { RUN_TRIGGER_KINDS, type RunProvenance } from './runs.ts';

export const storedRunProvenanceSchema = z.object({
  kind: z.enum(RUN_TRIGGER_KINDS),
  actorId: z.string().optional(),
  sourceId: z.string().optional(),
  onBehalfOfOwner: z.boolean(),
}) satisfies z.ZodType<RunProvenance>;

export const UNTRUSTED_RUN_PROVENANCE: RunProvenance = { kind: 'event', onBehalfOfOwner: false };
