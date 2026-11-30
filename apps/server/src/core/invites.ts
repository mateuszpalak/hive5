import type { Id, InviteRole, OrgInvite } from '@hive/contracts';
import type { Db, Queryable } from './db.ts';

/** PLQ-477: how long an invite stays valid (resending renews it) */
export const INVITE_TTL_DAYS = 14;

const INVITE_SELECT = `
  i.id, i.org_id, i.email, i.role, i.created_at, i.sent_at, i.expires_at, i.expires_at <= now() AS expired,
  u.id AS inviter_id, u.name AS inviter_name`;

type InviteRow = Omit<OrgInvite, 'invitedBy'> & { inviterId: Id | null; inviterName: string | null };

const toInvite = ({ inviterId, inviterName, ...r }: InviteRow): OrgInvite => ({ ...r, invitedBy: inviterId ? { id: inviterId, name: inviterName ?? '' } : null });

export type CreateInviteResult = { invite: OrgInvite } | { error: 'member' | 'pending' };

/** Pending org invites (table `org_invites`, migration 026). */
export class OrgInvites {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async #get(db: Queryable, id: Id): Promise<OrgInvite | null> {
    const [row] = await db.unsafe<InviteRow[]>(`SELECT ${INVITE_SELECT} FROM org_invites i LEFT JOIN users u ON u.id = i.invited_by WHERE i.id = $1`, [id]);
    return row ? toInvite(row) : null;
  }

  /** pending invites of an org (expired ones included, flagged), newest first */
  async listPending(orgId: Id): Promise<OrgInvite[]> {
    const rows = await this.#db.unsafe<InviteRow[]>(
      `SELECT ${INVITE_SELECT} FROM org_invites i LEFT JOIN users u ON u.id = i.invited_by
       WHERE i.org_id = $1 AND i.status = 'pending' ORDER BY i.sent_at DESC`,
      [orgId],
    );
    return rows.map(toInvite);
  }

  /**
   * Invite `email` to the org. Refused when the person is already a member or has an invite that
   * is still valid; an expired pending invite is renewed with the new role and inviter.
   */
  async create(orgId: Id, email: string, role: InviteRole, invitedBy: Id): Promise<CreateInviteResult> {
    return this.#db.begin(async (tx) => {
      const [member] = await tx`
        SELECT 1 FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ${orgId} AND lower(u.email) = ${email}`;
      if (member) return { error: 'member' as const };
      const [pending] = await tx<{ id: Id; expired: boolean }[]>`
        SELECT id, expires_at <= now() AS expired FROM org_invites WHERE org_id = ${orgId} AND email = ${email} AND status = 'pending' FOR UPDATE`;
      if (pending && !pending.expired) return { error: 'pending' as const };
      const expires = tx`now() + make_interval(days => ${INVITE_TTL_DAYS})`;
      const [row] = pending
        ? await tx<{ id: Id }[]>`
            UPDATE org_invites SET role = ${role}, invited_by = ${invitedBy}, sent_at = now(), expires_at = ${expires}
            WHERE id = ${pending.id} RETURNING id`
        : await tx<{ id: Id }[]>`
            INSERT INTO org_invites (org_id, email, role, invited_by, expires_at)
            VALUES (${orgId}, ${email}, ${role}, ${invitedBy}, ${expires}) RETURNING id`;
      return { invite: (await this.#get(tx, row!.id))! };
    });
  }

  /** renew a pending invite (new expiry, sent now); null when there is no such pending invite */
  async resend(orgId: Id, id: Id): Promise<OrgInvite | null> {
    const [row] = await this.#db<{ id: Id }[]>`
      UPDATE org_invites SET sent_at = now(), expires_at = now() + make_interval(days => ${INVITE_TTL_DAYS})
      WHERE id = ${id} AND org_id = ${orgId} AND status = 'pending' RETURNING id`;
    return row ? this.#get(this.#db, row.id) : null;
  }

  /** cancel a pending invite; the e-mail it named can no longer use it to sign in */
  async revoke(orgId: Id, id: Id, by: Id): Promise<OrgInvite | null> {
    const invite = await this.#get(this.#db, id);
    if (!invite || invite.orgId !== orgId) return null;
    const rows = await this.#db`
      UPDATE org_invites SET status = 'revoked', revoked_at = now(), revoked_by = ${by}
      WHERE id = ${id} AND org_id = ${orgId} AND status = 'pending' RETURNING id`;
    return rows.length ? invite : null;
  }

  /**
   * true when `email` may sign in without an allowlist entry: it has an invite that can still be
   * accepted, or it still belongs to an org it joined through an accepted invite. A membership
   * that came only from the allowlist does not count, so removing an address from the allowlist
   * keeps locking that person out.
   */
  async admitsWithoutAllowlist(email: string): Promise<boolean> {
    const e = email.trim().toLowerCase();
    const [row] = await this.#db`
      SELECT 1 FROM org_invites WHERE email = ${e} AND status = 'pending' AND expires_at > now()
      UNION ALL
      SELECT 1 FROM org_invites i
        JOIN users u ON u.id = i.accepted_by
        JOIN org_members m ON m.org_id = i.org_id AND m.user_id = u.id
      WHERE i.status = 'accepted' AND lower(u.email) = ${e} AND u.disabled_at IS NULL
      LIMIT 1`;
    return Boolean(row);
  }
}
