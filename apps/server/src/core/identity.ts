import type { Id, Me, Org, OrgMember, OrgRole, OrgWithRole, Project, User, UserSettings } from '@hive/contracts';
import type { Db, Queryable } from './db.ts';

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

export interface UpsertUserInput {
  email: string;
  name?: string;
  avatarUrl?: string | null;
  googleSub?: string | null;
}

const USER_COLS = 'id, email, name, avatar_url, created_at';

/** Identity & org membership queries shared by auth and core routes. */
export class Identity {
  readonly #db: Db;
  readonly #orgName: string;

  constructor(db: Db, orgName: string) {
    this.#db = db;
    this.#orgName = orgName;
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
            name = CASE WHEN ${input.name ?? null}::text IS NULL THEN name ELSE ${name} END,
            avatar_url = COALESCE(${input.avatarUrl ?? null}, avatar_url),
            google_sub = COALESCE(google_sub, ${input.googleSub ?? null}),
            last_login_at = now()
          WHERE id = ${existing.id}
          RETURNING id, email, name, avatar_url, created_at`;
        return u!;
      }
      const [u] = await tx<User[]>`
        INSERT INTO users (email, name, avatar_url, google_sub, last_login_at)
        VALUES (${email}, ${name}, ${input.avatarUrl ?? null}, ${input.googleSub ?? null}, now())
        RETURNING id, email, name, avatar_url, created_at`;
      return u!;
    });
  }

  /**
   * Make sure the user belongs to an org. The very first user creates the org and becomes its
   * owner; later users join the oldest org as members.
   */
  async ensureMembership(userId: Id): Promise<{ org: Org; role: OrgRole; created: boolean }> {
    return this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${FIRST_USER_LOCK})`;
      const [mine] = await tx<(Org & { role: OrgRole })[]>`
        SELECT o.id, o.name, o.slug, o.created_at, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id
        WHERE m.user_id = ${userId} ORDER BY m.joined_at LIMIT 1`;
      if (mine) {
        const { role, ...org } = mine;
        return { org, role, created: false };
      }
      const [oldest] = await tx<Org[]>`SELECT id, name, slug, created_at FROM orgs ORDER BY created_at LIMIT 1`;
      if (oldest) {
        await tx`INSERT INTO org_members (org_id, user_id, role) VALUES (${oldest.id}, ${userId}, 'member')`;
        return { org: oldest, role: 'member' as OrgRole, created: false };
      }
      const [org] = await tx<Org[]>`
        INSERT INTO orgs (name, slug) VALUES (${this.#orgName}, ${slugify(this.#orgName)})
        RETURNING id, name, slug, created_at`;
      await tx`INSERT INTO org_members (org_id, user_id, role) VALUES (${org!.id}, ${userId}, 'owner')`;
      return { org: org!, role: 'owner' as OrgRole, created: true };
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

  async listMembers(orgId: Id): Promise<(OrgMember & { user: User })[]> {
    const rows = await this.#db<(OrgMember & { email: string; name: string; avatarUrl: string | null; createdAt: string })[]>`
      SELECT m.org_id, m.user_id, m.role, m.joined_at, u.email, u.name, u.avatar_url, u.created_at
      FROM org_members m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = ${orgId} AND u.disabled_at IS NULL ORDER BY u.name`;
    return rows.map((r) => ({
      orgId: r.orgId,
      userId: r.userId,
      role: r.role,
      joinedAt: r.joinedAt,
      user: { id: r.userId, email: r.email, name: r.name, avatarUrl: r.avatarUrl, createdAt: r.createdAt },
    }));
  }

  async getSettings(userId: Id): Promise<UserSettings> {
    const [row] = await this.#db<{ settings: UserSettings }[]>`SELECT settings FROM user_settings WHERE user_id = ${userId}`;
    return row?.settings ?? {};
  }

  /** Shallow-merge settings; keys set to null are removed. */
  async updateSettings(userId: Id, patch: Record<string, unknown>): Promise<UserSettings> {
    const [row] = await this.#db<{ settings: UserSettings }[]>`
      INSERT INTO user_settings (user_id, settings) VALUES (${userId}, jsonb_strip_nulls(${this.#db.json(patch as never)}::jsonb))
      ON CONFLICT (user_id) DO UPDATE SET
        settings = jsonb_strip_nulls(user_settings.settings || EXCLUDED.settings || ${this.#db.json(patch as never)}::jsonb),
        updated_at = now()
      RETURNING settings`;
    return row!.settings;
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
}
