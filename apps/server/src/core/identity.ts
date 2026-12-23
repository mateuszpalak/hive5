import {
  serverLocaleOf,
  type Id,
  type Me,
  type Org,
  type OrgMember,
  type OrgRole,
  type OrgWithRole,
  type Project,
  type ProjectRepo,
  type ServerLocale,
  type User,
  type UserSettings,
  sm,
} from '@hive/contracts';
import type { Db, Queryable } from './db.ts';
import { conflict, HttpError } from './errors.ts';
import { inviteTokenHash, type InviteProof } from './invites.ts';
import { listOrgRepos, listProjectRepos, REPO_COLS } from './project-repos.ts';

export const MAX_SETTINGS_BYTES = 256 * 1024;

export function assertSettingsSize(settings: Record<string, unknown>): void {
  if (Buffer.byteLength(JSON.stringify(settings)) > MAX_SETTINGS_BYTES) throw new HttpError(413, 'payload_too_large', sm('requestTooLarge'));
}

const FIRST_USER_LOCK = 4_829_118;

export function slugify(input: string): string {
  const s = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'x';
}

export interface EnsuredMembership {
  org: Org;
  role: OrgRole;
  created: boolean;
  joined: OrgMember[];
}

export interface MembershipOptions {
  allowFallback: boolean;
  invites: InviteProof;
}

export interface UpsertUserInput {
  email: string;
  name?: string;
  avatarUrl?: string | null;
  googleSub?: string | null;
}

const LIVE_STATUS = (t: string) =>
  `CASE WHEN ${t}status_expires_at <= now() THEN NULL ELSE ${t}status_emoji END AS status_emoji, ` +
  `CASE WHEN ${t}status_expires_at <= now() THEN '' ELSE ${t}status_text END AS status_text, ` +
  `CASE WHEN ${t}status_expires_at <= now() THEN NULL ELSE ${t}status_expires_at END AS status_expires_at`;
const USER_COLS = `id, email, name, avatar_url, created_at, title, timezone, ${LIVE_STATUS('')}, avatar_custom`;

export interface ProfilePatch {
  name?: string;
  title?: string;
  timezone?: string | null;
  statusEmoji?: string | null;
  statusText?: string;
  statusExpiresAt?: string | null;
  avatarEmoji?: string | null;
}

export class Identity {
  readonly #db: Db;
  readonly #orgName: string;
  readonly #membershipListeners = new Set<() => void>();

  constructor(db: Db, orgName: string) {
    this.#db = db;
    this.#orgName = orgName;
  }

  onMembershipChange(listener: () => void): void {
    this.#membershipListeners.add(listener);
  }

  #membershipChanged(): void {
    for (const listener of this.#membershipListeners) listener();
  }

  async upsertUser(input: UpsertUserInput): Promise<User> {
    const email = input.email.trim().toLowerCase();
    const name = input.name?.trim() || email.split('@')[0]!;
    return this.#db.begin(async (tx) => {
      let existing: User | undefined;
      if (input.googleSub) {
        [existing] = await tx.unsafe<User[]>(`SELECT ${USER_COLS} FROM users WHERE google_sub = $1`, [input.googleSub]);
      }
      if (!existing) [existing] = await tx.unsafe<User[]>(`SELECT ${USER_COLS} FROM users WHERE lower(email) = $1`, [email]);
      if (existing) {
        const [u] = await tx<User[]>`
          UPDATE users SET
            name = CASE WHEN ${input.name ?? null}::text IS NULL OR name_custom THEN name ELSE ${name} END,
            avatar_url = CASE WHEN avatar_custom THEN avatar_url ELSE COALESCE(${input.avatarUrl ?? null}, avatar_url) END,
            provider_avatar_url = COALESCE(${input.avatarUrl ?? null}, provider_avatar_url),
            google_sub = COALESCE(google_sub, ${input.googleSub ?? null}),
            last_login_at = now()
          WHERE id = ${existing.id}
          RETURNING ${tx.unsafe(USER_COLS)}`;
        return u!;
      }
      const [u] = await tx<User[]>`
        INSERT INTO users (email, name, avatar_url, provider_avatar_url, google_sub, last_login_at)
        VALUES (${email}, ${name}, ${input.avatarUrl ?? null}, ${input.avatarUrl ?? null}, ${input.googleSub ?? null}, now())
        RETURNING ${tx.unsafe(USER_COLS)}`;
      return u!;
    });
  }

  async clearUnverifiedPassword(input: { email: string; googleSub: string }): Promise<Id | null> {
    const [user] = await this.#db<{ id: Id }[]>`
      UPDATE users SET password_hash = NULL, password_changed_at = now()
      WHERE lower(email) = ${input.email.trim().toLowerCase()} AND google_sub IS NULL AND password_hash IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM users linked WHERE linked.google_sub = ${input.googleSub})
      RETURNING id`;
    return user?.id ?? null;
  }

  async ensureMembership(userId: Id, opts: MembershipOptions): Promise<EnsuredMembership | null> {
    const membership = await this.#joinOrgs(userId, opts);
    if (membership?.joined.length) this.#membershipChanged();
    return membership;
  }

  async #joinOrgs(userId: Id, opts: MembershipOptions): Promise<EnsuredMembership | null> {
    return this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${FIRST_USER_LOCK})`;
      const joined: OrgMember[] = [];
      const proven = opts.invites.by === 'verified_email' ? tx`true` : tx`i.token_hash = ${inviteTokenHash(opts.invites.token ?? '')}`;
      const invites = await tx<{ id: Id; orgId: Id; role: OrgRole }[]>`
        SELECT i.id, i.org_id, i.role FROM org_invites i JOIN users u ON lower(u.email) = i.email
        WHERE u.id = ${userId} AND i.status = 'pending' AND i.expires_at > now() AND ${proven}
        ORDER BY i.sent_at FOR UPDATE OF i`;
      for (const inv of invites) {
        const [member] = await tx<OrgMember[]>`
          INSERT INTO org_members (org_id, user_id, role) VALUES (${inv.orgId}, ${userId}, ${inv.role})
          ON CONFLICT (org_id, user_id) DO NOTHING
          RETURNING org_id, user_id, role, joined_at`;
        if (member) joined.push(member);
        await tx`UPDATE org_invites SET status = 'accepted', accepted_at = now(), accepted_by = ${userId}, token_hash = NULL WHERE id = ${inv.id}`;
        await tx`DELETE FROM org_member_removals WHERE org_id = ${inv.orgId} AND user_id = ${userId}`;
      }
      const [mine] = await tx<(Org & { role: OrgRole })[]>`
        SELECT o.id, o.name, o.slug, o.created_at, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id
        WHERE m.user_id = ${userId} ORDER BY m.joined_at LIMIT 1`;
      if (mine) {
        const { role, ...org } = mine;
        return { org, role, created: false, joined };
      }
      if (!opts.allowFallback) return null;
      const [oldest] = await tx<Org[]>`SELECT id, name, slug, created_at FROM orgs ORDER BY created_at LIMIT 1`;
      if (oldest) {
        const [removed] = await tx`SELECT 1 FROM org_member_removals WHERE org_id = ${oldest.id} AND user_id = ${userId}`;
        if (removed) return null;
        const [member] = await tx<OrgMember[]>`
          INSERT INTO org_members (org_id, user_id, role) VALUES (${oldest.id}, ${userId}, 'member')
          RETURNING org_id, user_id, role, joined_at`;
        return { org: oldest, role: 'member' as OrgRole, created: false, joined: [member!] };
      }
      const [org] = await tx<Org[]>`
        INSERT INTO orgs (name, slug) VALUES (${this.#orgName}, ${slugify(this.#orgName)})
        RETURNING id, name, slug, created_at`;
      const [member] = await tx<OrgMember[]>`
        INSERT INTO org_members (org_id, user_id, role) VALUES (${org!.id}, ${userId}, 'owner')
        RETURNING org_id, user_id, role, joined_at`;
      return { org: org!, role: 'owner' as OrgRole, created: true, joined: [member!] };
    });
  }

  async hasUsers(): Promise<boolean> {
    const [row] = await this.#db<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM users) AS any`;
    return Boolean(row?.any);
  }

  async createFirstAdmin(input: { email: string; name: string; passwordHash: string }): Promise<{ user: User; membership: EnsuredMembership } | null> {
    const email = input.email.trim().toLowerCase();
    return this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${FIRST_USER_LOCK})`;
      const [existing] = await tx`SELECT 1 FROM users LIMIT 1`;
      if (existing) return null;
      const [user] = await tx<User[]>`
        INSERT INTO users (email, name, name_custom, password_hash, password_changed_at, last_login_at)
        VALUES (${email}, ${input.name.trim()}, true, ${input.passwordHash}, now(), now())
        RETURNING ${tx.unsafe(USER_COLS)}`;
      const [org] = await tx<Org[]>`
        INSERT INTO orgs (name, slug) VALUES (${this.#orgName}, ${slugify(this.#orgName)})
        RETURNING id, name, slug, created_at`;
      const [member] = await tx<OrgMember[]>`
        INSERT INTO org_members (org_id, user_id, role) VALUES (${org!.id}, ${user!.id}, 'owner')
        RETURNING org_id, user_id, role, joined_at`;
      return { user: user!, membership: { org: org!, role: 'owner' as OrgRole, created: true, joined: [member!] } };
    });
  }

  async passwordCredentials(email: string): Promise<{ userId: Id; passwordHash: string } | null> {
    const [row] = await this.#db<{ id: Id; passwordHash: string }[]>`
      SELECT id, password_hash FROM users
      WHERE lower(email) = ${email.trim().toLowerCase()} AND password_hash IS NOT NULL AND disabled_at IS NULL`;
    return row ? { userId: row.id, passwordHash: row.passwordHash } : null;
  }

  async createPasswordUser(input: { email: string; name: string; passwordHash: string }): Promise<User | null> {
    const [user] = await this.#db<User[]>`
      INSERT INTO users (email, name, name_custom, password_hash, password_changed_at, last_login_at)
      VALUES (${input.email.trim().toLowerCase()}, ${input.name.trim()}, true, ${input.passwordHash}, now(), now())
      ON CONFLICT ((lower(email))) DO NOTHING
      RETURNING ${this.#db.unsafe(USER_COLS)}`;
    return user ?? null;
  }

  async deleteUserWithoutMembership(userId: Id): Promise<void> {
    await this.#db`DELETE FROM users WHERE id = ${userId} AND NOT EXISTS (SELECT 1 FROM org_members WHERE user_id = ${userId})`;
  }

  async changePassword(input: { userId: Id; currentHash: string; passwordHash: string; keepSessionId: Id }): Promise<Id[] | null> {
    return this.#db.begin(async (tx) => {
      const changed = await tx`
        UPDATE users SET password_hash = ${input.passwordHash}, password_changed_at = now()
        WHERE id = ${input.userId} AND password_hash = ${input.currentHash} AND disabled_at IS NULL RETURNING id`;
      if (!changed.length) return null;
      await tx`UPDATE auth_codes SET used_at = now() WHERE user_id = ${input.userId} AND used_at IS NULL`;
      const revoked = await tx<{ id: Id }[]>`
        UPDATE sessions SET revoked_at = now() WHERE user_id = ${input.userId} AND id <> ${input.keepSessionId} AND revoked_at IS NULL RETURNING id`;
      return revoked.map((r) => r.id);
    });
  }

  async resetPassword(email: string, passwordHash: string): Promise<{ userId: Id; revokedSessions: number } | null> {
    return this.#db.begin(async (tx) => {
      const [user] = await tx<{ id: Id }[]>`
        UPDATE users SET password_hash = ${passwordHash}, password_changed_at = now()
        WHERE lower(email) = ${email.trim().toLowerCase()} AND disabled_at IS NULL
        RETURNING id`;
      if (!user) return null;
      const revoked = await tx`UPDATE sessions SET revoked_at = now() WHERE user_id = ${user.id} AND revoked_at IS NULL RETURNING id`;
      return { userId: user.id, revokedSessions: revoked.length };
    });
  }

  async touchLogin(userId: Id): Promise<void> {
    await this.#db`UPDATE users SET last_login_at = now() WHERE id = ${userId}`;
  }

  async #assertOwnerRemainsWithout(tx: Queryable, orgId: Id, userId: Id): Promise<void> {
    const owners = await tx<{ userId: Id }[]>`
      SELECT user_id FROM org_members WHERE org_id = ${orgId} AND role = 'owner' ORDER BY user_id FOR UPDATE`;
    if (owners.length === 1 && owners[0]!.userId === userId) throw conflict(sm('organizationMustLeastOneOwner'));
  }

  async setMemberRole(orgId: Id, userId: Id, role: OrgRole): Promise<OrgMember | null> {
    return this.#db.begin(async (tx) => {
      if (role !== 'owner') await this.#assertOwnerRemainsWithout(tx, orgId, userId);
      const [member] = await tx<OrgMember[]>`
        UPDATE org_members SET role = ${role} WHERE org_id = ${orgId} AND user_id = ${userId}
        RETURNING org_id, user_id, role, joined_at`;
      return member ?? null;
    });
  }

  async removeMember(orgId: Id, userId: Id, removedBy: Id): Promise<{ remainingOrgs: number } | null> {
    try {
      return await this.#deleteMember(orgId, userId, removedBy);
    } finally {
      this.#membershipChanged();
    }
  }

  async #deleteMember(orgId: Id, userId: Id, removedBy: Id): Promise<{ remainingOrgs: number } | null> {
    return this.#db.begin(async (tx) => {
      await this.#assertOwnerRemainsWithout(tx, orgId, userId);
      const rows = await tx`DELETE FROM org_members WHERE org_id = ${orgId} AND user_id = ${userId} RETURNING user_id`;
      if (rows.length === 0) return null;
      await tx`
        INSERT INTO org_member_removals (org_id, user_id, removed_by) VALUES (${orgId}, ${userId}, ${removedBy})
        ON CONFLICT (org_id, user_id) DO UPDATE SET removed_by = EXCLUDED.removed_by, removed_at = now()`;
      const [{ count } = { count: 0 }] = await tx<{ count: number }[]>`SELECT count(*)::int AS count FROM org_members WHERE user_id = ${userId}`;
      return { remainingOrgs: count };
    });
  }

  async getUser(userId: Id, db: Queryable = this.#db): Promise<User | null> {
    const [u] = await db.unsafe<User[]>(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [userId]);
    return u ?? null;
  }

  async listOrgs(userId: Id): Promise<OrgWithRole[]> {
    return this.#db<OrgWithRole[]>`
      SELECT o.id, o.name, o.slug, o.created_at, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id
      WHERE m.user_id = ${userId} ORDER BY m.joined_at`;
  }

  async getOrgRole(userId: Id, orgId: Id): Promise<OrgRole | null> {
    const [row] = await this.#db<{ role: OrgRole }[]>`SELECT role FROM org_members WHERE user_id = ${userId} AND org_id = ${orgId}`;
    return row?.role ?? null;
  }

  async orgMemberIds(orgId: Id): Promise<Id[]> {
    const rows = await this.#db<{ userId: Id }[]>`SELECT user_id FROM org_members WHERE org_id = ${orgId}`;
    return rows.map((r) => r.userId);
  }

  async listMembers(orgId: Id, onlyUserId?: Id): Promise<(OrgMember & { user: User })[]> {
    const rows = await this.#db<(OrgMember & Omit<User, 'id'>)[]>`
      SELECT m.org_id, m.user_id, m.role, m.joined_at,
             u.email, u.name, u.avatar_url, u.created_at, u.title, u.timezone, ${this.#db.unsafe(LIVE_STATUS('u.'))}, u.avatar_custom
      FROM org_members m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = ${orgId} AND u.disabled_at IS NULL ${onlyUserId ? this.#db`AND m.user_id = ${onlyUserId}` : this.#db``}
      ORDER BY u.name`;
    return rows.map(({ orgId: o, userId, role, joinedAt, ...u }) => ({ orgId: o, userId, role, joinedAt, user: { id: userId, ...u } }));
  }

  async updateProfile(userId: Id, patch: ProfilePatch): Promise<User | null> {
    const has = (k: keyof ProfilePatch) => Object.prototype.hasOwnProperty.call(patch, k);
    const db = this.#db;
    const newStatus = (has('statusText') || has('statusEmoji')) && !has('statusExpiresAt');
    const [u] = await db<User[]>`
      UPDATE users SET
        name = ${has('name') ? db`${patch.name!}` : db`name`},
        name_custom = ${has('name') ? db`true` : db`name_custom`},
        title = ${has('title') ? db`${patch.title ?? ''}` : db`title`},
        timezone = ${has('timezone') ? db`${patch.timezone ?? null}` : db`timezone`},
        status_emoji = ${has('statusEmoji') ? db`${patch.statusEmoji ?? null}` : db`status_emoji`},
        status_text = ${has('statusText') ? db`${patch.statusText ?? ''}` : db`status_text`},
        status_expires_at = ${has('statusExpiresAt') ? db`${patch.statusExpiresAt ?? null}::timestamptz` : newStatus ? db`NULL` : db`status_expires_at`},
        avatar_url = ${has('avatarEmoji') ? (patch.avatarEmoji ? db`${patch.avatarEmoji}` : db`provider_avatar_url`) : db`avatar_url`},
        avatar_custom = ${has('avatarEmoji') ? db`${Boolean(patch.avatarEmoji)}` : db`avatar_custom`}
      WHERE id = ${userId} AND disabled_at IS NULL
      RETURNING ${db.unsafe(USER_COLS)}`;
    return u ?? null;
  }

  async getSettings(userId: Id): Promise<UserSettings> {
    const [row] = await this.#db<{ settings: UserSettings }[]>`SELECT settings FROM user_settings WHERE user_id = ${userId}`;
    return row?.settings ?? {};
  }

  async localeOf(userId: Id | null | undefined): Promise<ServerLocale> {
    if (!userId) return 'en';
    try {
      return serverLocaleOf(await this.getSettings(userId));
    } catch {
      return 'en';
    }
  }

  async updateSettings(userId: Id, rawPatch: Record<string, unknown>): Promise<UserSettings> {
    const patch = dropRetiredSettings(rawPatch);
    return this.#db.begin(async (tx) => {
      const [row] = await tx<{ settings: UserSettings }[]>`
        INSERT INTO user_settings (user_id, settings) VALUES (${userId}, jsonb_strip_nulls(${tx.json(patch as never)}::jsonb))
        ON CONFLICT (user_id) DO UPDATE SET
          settings = jsonb_strip_nulls(user_settings.settings || EXCLUDED.settings || ${tx.json(patch as never)}::jsonb),
          updated_at = now()
        RETURNING settings`;
      assertSettingsSize(row!.settings);
      return row!.settings;
    });
  }

  async getMe(userId: Id): Promise<Me | null> {
    const user = await this.getUser(userId);
    if (!user) return null;
    const [orgs, settings] = await Promise.all([this.listOrgs(userId), this.getSettings(userId)]);
    return { user, orgs, settings };
  }

  async getProject(projectId: Id): Promise<Project | null> {
    const [p] = await this.#db<Project[]>`
      SELECT id, org_id, name, slug, description, settings, created_at, archived_at FROM projects WHERE id = ${projectId}`;
    return p ?? null;
  }

  async listProjectRepos(projectId: Id, db: Queryable = this.#db): Promise<ProjectRepo[]> {
    return listProjectRepos(db, projectId);
  }

  async listOrgRepos(orgId: Id, db: Queryable = this.#db): Promise<ProjectRepo[]> {
    return listOrgRepos(db, orgId);
  }

  async getProjectRepo(repoId: Id): Promise<ProjectRepo | null> {
    const [r] = await this.#db.unsafe<ProjectRepo[]>(`SELECT ${REPO_COLS} FROM project_repos WHERE id = $1`, [repoId]);
    return r ?? null;
  }
}

function dropRetiredSettings(patch: Record<string, unknown>): Record<string, unknown> {
  const dashboard = patch.dashboard;
  if (!dashboard || typeof dashboard !== 'object' || Array.isArray(dashboard) || !('projectId' in dashboard)) return patch;
  const rest: Record<string, unknown> = { ...(dashboard as Record<string, unknown>) };
  delete rest.projectId;
  return { ...patch, dashboard: rest };
}
