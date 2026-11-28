import { z } from 'zod';
import type { Me, OrgMember, Project, User } from './domain.ts';
import { statusExpiresAtSchema } from './statuses.ts';

/** Error body returned by every failing API call. */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export const sessionClientSchema = z.enum(['web', 'desktop', 'mobile', 'api']);

// ---- auth -------------------------------------------------------------------------------------

export interface AuthConfigResponse {
  google: boolean;
  devLogin: boolean;
  /** server version, shown in the desktop "about" box */
  version: string;
}

export const devLoginBodySchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120).optional(),
  client: sessionClientSchema.default('web'),
});
export type DevLoginBody = z.input<typeof devLoginBodySchema>;

export const authExchangeBodySchema = z.object({
  code: z.string().min(16).max(200),
  /** PKCE verifier when /auth/google/start was given `challenge` */
  verifier: z.string().min(43).max(128).optional(),
});
export type AuthExchangeBody = z.infer<typeof authExchangeBodySchema>;

/** Returned by dev login and /auth/exchange. Browser clients also get an httpOnly cookie. */
export interface AuthTokenResponse {
  token: string;
  expiresAt: string;
  user: User;
}

// ---- core api ---------------------------------------------------------------------------------

export type MeResponse = Me;

export const createProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .optional(),
  description: z.string().max(4000).default(''),
  settings: z.record(z.string(), z.unknown()).default({}),
});
export type CreateProjectBody = z.input<typeof createProjectBodySchema>;

export const updateProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(4000).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  archived: z.boolean().optional(),
});
export type UpdateProjectBody = z.input<typeof updateProjectBodySchema>;

export interface ProjectsResponse {
  projects: Project[];
}

export interface OrgMembersResponse {
  members: (OrgMember & { user: User; online: boolean })[];
}

export type OrgMemberProfile = OrgMembersResponse['members'][number];

/** GET /api/orgs/:orgId/members/:userId */
export interface OrgMemberResponse {
  member: OrgMemberProfile;
}

/** true when `tz` is an IANA time zone this runtime knows */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const profileEmoji = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .refine((s) => !/[\s<>"'`]/.test(s) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s), 'Wybierz emoji');

/**
 * PATCH /api/me/profile — every field optional; `null` clears it (avatarEmoji: null = back to the
 * Google photo).
 */
export const updateProfileBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Podaj imię i nazwisko').max(80),
    title: z.string().trim().max(80),
    timezone: z.string().trim().max(64).refine(isValidTimeZone, 'Nieznana strefa czasowa').nullable(),
    statusEmoji: profileEmoji.nullable(),
    statusText: z.string().trim().max(100),
    statusExpiresAt: statusExpiresAtSchema,
    avatarEmoji: profileEmoji.nullable(),
  })
  .partial()
  .strict();
export type UpdateProfileBody = z.input<typeof updateProfileBodySchema>;

export const updateSettingsBodySchema = z.record(z.string(), z.unknown());

export const updateMemberRoleBodySchema = z.object({ role: z.enum(['member', 'admin', 'owner']) });

export const createApiTokenBodySchema = z.object({ name: z.string().trim().min(1).max(80) });
export interface ApiTokenInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

/** Header used by clients to select the current org (defaults to the user's first org). */
export const ORG_HEADER = 'x-hive-org';
export const SESSION_COOKIE = 'hive_session';
