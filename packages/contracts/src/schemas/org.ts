import { z } from 'zod';
import type { OrgMembersResponse } from '../api.ts';
import { ORG_ROLES } from '../identity.ts';
import { userSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

export const orgMembersResponseSchema = conforms<OrgMembersResponse>()(
  z.looseObject({
    members: z.array(
      z.looseObject({
        orgId: idSchema,
        userId: idSchema,
        role: tolerantEnum(ORG_ROLES, 'member'),
        joinedAt: isoDateSchema,
        user: userSchema,
        online: z.boolean(),
      }),
    ),
  }),
);
