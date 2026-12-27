import { z } from 'zod';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS, type Project, type ProjectRepo, type ProjectRepoSourceKind } from './projects.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { Me } from './user-settings.ts';
import type { OrgMember, User } from './identity.ts';
import { statusExpiresAtSchema } from './statuses.ts';

export const sessionClientSchema = z.enum(['web', 'desktop', 'mobile', 'api']);

export interface AuthConfigResponse {
  google: boolean;
  devLogin: boolean;
  password: boolean;
  signup: boolean;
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
  verifier: z.string().min(43).max(128).optional(),
});
export type AuthExchangeBody = z.infer<typeof authExchangeBodySchema>;

export const SETUP_TOKEN_PREFIX = 'hive_setup_';
export const INVITE_TOKEN_PREFIX = 'hive_invite_';
const INVITE_TOKEN_IN_TEXT = /hive_invite_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/;
const inviteTokenField = z.string().trim().max(200).optional();

export function findInviteToken(text: string): string | null {
  return INVITE_TOKEN_IN_TEXT.exec(text)?.[0] ?? null;
}
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

export const setupStatusResponseSchema = z.object({ needsSetup: z.boolean() });
export type SetupStatusResponse = z.infer<typeof setupStatusResponseSchema>;

export const setupAdminBodySchema = z.object({
  token: z.string().min(1).max(200),
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(120),
  password: z.string().max(PASSWORD_MAX_LENGTH),
  client: sessionClientSchema.default('web'),
});
export type SetupAdminBody = z.input<typeof setupAdminBodySchema>;

export const passwordLoginBodySchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  inviteToken: inviteTokenField,
  client: sessionClientSchema.default('web'),
});
export type PasswordLoginBody = z.input<typeof passwordLoginBodySchema>;

export const passwordSignupBodySchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(120),
  password: z.string().max(PASSWORD_MAX_LENGTH),
  inviteToken: inviteTokenField,
  client: sessionClientSchema.default('web'),
});
export type PasswordSignupBody = z.input<typeof passwordSignupBodySchema>;

export const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().max(PASSWORD_MAX_LENGTH),
});
export type ChangePasswordBody = z.input<typeof changePasswordBodySchema>;

export interface PasswordStatus {
  changeable: boolean;
}

export interface PasswordChanged {
  revokedSessions: number;
}

export interface AuthTokenResponse {
  token: string;
  expiresAt: string;
  user: User;
}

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

export const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const PROJECT_REPO_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const GIT_URL_RE = /^(https:\/\/|git@|ssh:\/\/|file:\/\/)\S+$/;
export const SENTRY_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
export const PROJECT_BRANCH_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

const repoFields = {
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().regex(PROJECT_REPO_SLUG_RE, 'Identifier: lowercase letters, digits and hyphens'),
  role: z.enum(PROJECT_REPO_ROLES),
  description: z.string().max(2000),
  sourceKind: z.enum(PROJECT_REPO_SOURCE_KINDS),
  source: z.string().trim().min(1).max(500),
  githubRepo: z.union([z.string().trim().regex(GITHUB_REPO_RE, 'GitHub repository in the form owner/name'), z.literal(''), z.null()]),
  defaultBranch: z.union([z.string().trim().regex(PROJECT_BRANCH_RE, 'Invalid branch name'), z.literal(''), z.null()]),
  sentryProject: z.union([z.string().trim().regex(SENTRY_PROJECT_RE, 'Sentry project: letters, digits, hyphens and underscores'), z.literal(''), z.null()]),
  primary: z.boolean(),
};

export function projectRepoSourceError(kind: ProjectRepoSourceKind, source: string): string | null {
  if (kind === 'github') return GITHUB_REPO_RE.test(source) ? null : 'GitHub repository in the form owner/name';
  if (kind === 'url') return GIT_URL_RE.test(source) ? null : 'Git address: https://…, git@…, ssh://… or file://…';
  return source.startsWith('/') && !source.split('/').includes('..') ? null : 'The path must be absolute';
}

export function githubRepoOfUrl(url: string): string | null {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? m[1]! : null;
}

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

export interface OrgMemberResponse {
  member: OrgMemberProfile;
}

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

export const INVITE_ROLES = ['member', 'admin'] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const createOrgInviteBodySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email('Enter a valid e-mail address'),
  role: z.enum(INVITE_ROLES).default('member'),
});
export type CreateOrgInviteBody = z.input<typeof createOrgInviteBodySchema>;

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

export interface OrgInvitesResponse {
  invites: OrgInvite[];
  serverUrl: string;
}

export interface OrgInviteResponse {
  invite: OrgInvite;
  serverUrl: string;
  inviteToken?: string;
}

export function inviteJoinLink(serverUrl: string, inviteToken?: string): string {
  return `hive5://join?server=${encodeURIComponent(serverUrl)}${inviteToken ? `#token=${inviteToken}` : ''}`;
}

export function inviteWebLink(serverUrl: string, inviteToken?: string): string {
  return inviteToken ? `${serverUrl}/#invite=${inviteToken}` : serverUrl;
}

export const createApiTokenBodySchema = z.object({ name: z.string().trim().min(1).max(80) });
export interface ApiTokenInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export const ORG_HEADER = 'x-hive-org';
export const LOCALE_HEADER = 'x-hive-locale';
export const SESSION_COOKIE = 'hive_session';
