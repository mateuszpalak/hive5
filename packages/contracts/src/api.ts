import { z } from 'zod';
import type { Me, OrgMember, Project, User } from './domain.ts';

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
