import { z } from 'zod';
import type { OrgMembersResponse } from '../api.ts';
import { conforms } from '../wire-schema.ts';
import { orgMemberProfileSchema } from './core.ts';

export const orgMembersResponseSchema = conforms<OrgMembersResponse>()(z.looseObject({ members: z.array(orgMemberProfileSchema) }));
