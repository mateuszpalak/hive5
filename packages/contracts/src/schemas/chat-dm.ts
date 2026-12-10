import { z } from 'zod';
import type { Id } from '../primitives.ts';
import { conforms, idSchema } from '../wire-schema.ts';

export interface OpenDmResponse {
  channel: { id: Id };
}

export const openDmResponseSchema = conforms<OpenDmResponse>()(z.looseObject({ channel: z.looseObject({ id: idSchema }) }));
