import { z } from 'zod';
import type { OrgMembersResponse } from '../api.ts';
import { userSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

const orgMemberSchema = z.looseObject({
  orgId: idSchema,
  userId: idSchema,
  role: tolerantEnum(['member', 'admin', 'owner'], 'member'),
  joinedAt: isoDateSchema,
  user: userSchema,
  online: z.boolean(),
});

export const orgMembersResponseSchema = conforms<OrgMembersResponse>()(z.looseObject({ members: z.array(orgMemberSchema) }));
