import { z } from 'zod';
import { conforms } from '../wire-schema.ts';

export interface ProviderNamesResponse {
  providers: { id: string; name: string }[];
}
export const providerNamesResponseSchema = conforms<ProviderNamesResponse>()(z.looseObject({ providers: z.array(z.looseObject({ id: z.string().max(200), name: z.string().max(500) })) }));
