import { z } from 'zod';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS, type Id, type IsoDate, type Me, type OrgMember, type Project, type ProjectRepo, type ProjectRepoSourceKind, type User } from './domain.ts';
import { statusExpiresAtSchema } from './statuses.ts';

export const sessionClientSchema = z.enum(['web', 'desktop', 'mobile', 'api']);

// ---- auth -------------------------------------------------------------------------------------

export interface AuthConfigResponse {
  google: boolean;
  devLogin: boolean;
  /**
   * PLQ-523 (D50): e-mail + password login is available (`POST /api/auth/password`), i.e. at least
   * one active account has a password. Older servers do not send it (read as false).
   */
  password: boolean;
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

// ---- first-run setup and password login (PLQ-523, D50) -------------------------------------------

/** Prefix of the one-time setup token (`HIVE_SETUP_TOKEN`, or the one the server logs at startup). */
export const SETUP_TOKEN_PREFIX = 'hive_setup_';
/** Shortest password the server accepts; a shorter one is answered with `weak_password`. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/** GET /api/setup (public): true while the server has no users and the first admin can be created. */
export const setupStatusResponseSchema = z.object({ needsSetup: z.boolean() });
export type SetupStatusResponse = z.infer<typeof setupStatusResponseSchema>;

/**
 * POST /api/setup/admin (public, one time): creates the org and its first admin (role `owner`) with
 * an e-mail and a password, then signs them in like any login (AuthTokenResponse, plus the session
 * cookie for `client: 'web'`). Errors: `invalid_setup_token`, `already_set_up`, `weak_password`
 * (shorter than PASSWORD_MIN_LENGTH), `validation_failed`, `rate_limited`.
 */
export const setupAdminBodySchema = z.object({
  token: z.string().min(1).max(200),
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(120),
  /** length is checked by the server (`weak_password`), not here, so the error stays specific */
  password: z.string().max(PASSWORD_MAX_LENGTH),
  client: sessionClientSchema.default('web'),
});
export type SetupAdminBody = z.input<typeof setupAdminBodySchema>;

/**
 * POST /api/auth/password: sign in with e-mail + password. Only accounts that have a password can
 * use it; there is no public sign-up. Errors: `invalid_credentials` (unknown e-mail, wrong password,
 * no password set or no org access, deliberately the same), `validation_failed`, `rate_limited`.
 */
export const passwordLoginBodySchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  client: sessionClientSchema.default('web'),
});
export type PasswordLoginBody = z.input<typeof passwordLoginBodySchema>;

/** Returned by dev login, password login, first-admin setup and /auth/exchange. Browser clients also get an httpOnly cookie. */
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

// ---- project repositories (PLQ-451, D36) ----------------------------------------------------

export const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const PROJECT_REPO_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** git URLs accepted as a repository source */
export const GIT_URL_RE = /^(https:\/\/|git@|ssh:\/\/|file:\/\/)\S+$/;
/** a Sentry project slug (PLQ-457: `ProjectRepo.sentryProject`) */
export const SENTRY_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

const repoFields = {
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().regex(PROJECT_REPO_SLUG_RE, 'Identifier: lowercase letters, digits and hyphens'),
  role: z.enum(PROJECT_REPO_ROLES),
  description: z.string().max(2000),
  sourceKind: z.enum(PROJECT_REPO_SOURCE_KINDS),
  source: z.string().trim().min(1).max(500),
  githubRepo: z.union([z.string().trim().regex(GITHUB_REPO_RE, 'GitHub repository in the form owner/name'), z.literal(''), z.null()]),
  defaultBranch: z.union([z.string().trim().regex(BRANCH_RE, 'Invalid branch name'), z.literal(''), z.null()]),
  sentryProject: z.union([z.string().trim().regex(SENTRY_PROJECT_RE, 'Sentry project: letters, digits, hyphens and underscores'), z.literal(''), z.null()]),
  primary: z.boolean(),
};

/** `source` must match its kind (owner/name, a git URL or an absolute path). */
export function projectRepoSourceError(kind: ProjectRepoSourceKind, source: string): string | null {
  if (kind === 'github') return GITHUB_REPO_RE.test(source) ? null : 'GitHub repository in the form owner/name';
  if (kind === 'url') return GIT_URL_RE.test(source) ? null : 'Git address: https://…, git@…, ssh://… or file://…';
  return source.startsWith('/') && !source.split('/').includes('..') ? null : 'The path must be absolute';
}

/** owner/name of a github.com git URL, or null */
export function githubRepoOfUrl(url: string): string | null {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}

/** POST /api/projects/:id/repos: `slug` defaults to the slugified name */
export const createProjectRepoBodySchema = z
  .object({
    ...repoFields,
    slug: repoFields.slug.optional(),
    role: repoFields.role.default('other'),
    description: repoFields.description.default(''),
    sourceKind: repoFields.sourceKind.default('github'),
    githubRepo: repoFields.githubRepo.optional(),
    defaultBranch: repoFields.defaultBranch.optional(),
    sentryProject: repoFields.sentryProject.optional(),
    primary: repoFields.primary.optional(),
  })
  .superRefine((b, ctx) => {
    const err = projectRepoSourceError(b.sourceKind, b.source);
    if (err) ctx.addIssue({ code: 'custom', path: ['source'], message: err });
  });
export type CreateProjectRepoBody = z.input<typeof createProjectRepoBodySchema>;

/** PATCH /api/projects/:id/repos/:repoId: fields left out stay; `primary: true` moves "primary" here */
export const updateProjectRepoBodySchema = z.object({
  name: repoFields.name.optional(),
  slug: repoFields.slug.optional(),
  role: repoFields.role.optional(),
  description: repoFields.description.optional(),
  sourceKind: repoFields.sourceKind.optional(),
  source: repoFields.source.optional(),
  githubRepo: repoFields.githubRepo.optional(),
  defaultBranch: repoFields.defaultBranch.optional(),
  sentryProject: repoFields.sentryProject.optional(),
  primary: z.literal(true).optional(),
  position: z.number().int().min(0).max(10_000).optional(),
});
export type UpdateProjectRepoBody = z.input<typeof updateProjectRepoBodySchema>;

/** GET /api/projects/:id/repos and GET /api/repos (every repository of the org) */
export interface ProjectReposResponse {
  repos: ProjectRepo[];
}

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
  .refine((s) => !/[\s<>"'`]/.test(s) && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s), 'Pick an emoji');

/**
 * PATCH /api/me/profile: every field optional; `null` clears it (avatarEmoji: null = back to the
 * Google photo).
 */
export const updateProfileBodySchema = z
  .object({
    name: z.string().trim().min(1, 'Enter your full name').max(80),
    title: z.string().trim().max(80),
    timezone: z.string().trim().max(64).refine(isValidTimeZone, 'Unknown time zone').nullable(),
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

/** PLQ-477: roles an invite can grant (ownership is handed over by changing a member's role) */
export const INVITE_ROLES = ['member', 'admin'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

/** POST /api/orgs/:orgId/invites */
export const createOrgInviteBodySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email('Enter a valid e-mail address'),
  role: z.enum(INVITE_ROLES).default('member'),
});
export type CreateOrgInviteBody = z.input<typeof createOrgInviteBodySchema>;

/** a pending invite (`expired` once `expiresAt` has passed; resending renews it) */
export interface OrgInvite {
  id: Id;
  orgId: Id;
  email: string;
  role: InviteRole;
  invitedBy: { id: Id; name: string } | null;
  createdAt: IsoDate;
  sentAt: IsoDate;
  expiresAt: IsoDate;
  expired: boolean;
}

/** GET /api/orgs/:orgId/invites; `serverUrl` is the address invited people connect to */
export interface OrgInvitesResponse {
  invites: OrgInvite[];
  serverUrl: string;
}

/** POST /api/orgs/:orgId/invites and …/:id/resend */
export interface OrgInviteResponse {
  invite: OrgInvite;
  serverUrl: string;
}

/** deep link that opens the desktop app on the server's address (`hive5://join?server=…`) */
export function inviteJoinLink(serverUrl: string): string {
  return `hive5://join?server=${encodeURIComponent(serverUrl)}`;
}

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
/**
 * PLQ-490 (D42): the language the client shows right now (`'en'` | `'pl'`, `'system'` already
 * resolved). Text the server writes for one viewer per request (Dashboard and Inbox cards) follows
 * it; without it the server uses the person's saved language (`serverLocaleOf`).
 */
export const LOCALE_HEADER = 'x-hive-locale';
export const SESSION_COOKIE = 'hive_session';
