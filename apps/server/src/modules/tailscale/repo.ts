import type { Id, IsoDate, TailscaleAuthKind } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

export interface IntegrationRow {
  orgId: Id;
  authKind: TailscaleAuthKind;
  tailnet: string;
  secretEnc: string;
  scopes: string[];
  authKeys: boolean;
  connectedBy: Id | null;
  connectedAt: IsoDate;
  updatedAt: IsoDate;
  verifiedAt: IsoDate | null;
}

export class TailscaleRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }
  async get(orgId: Id): Promise<IntegrationRow | null> {
    const [row] = await this.#db<IntegrationRow[]>`SELECT * FROM runner_tailscale_integrations WHERE org_id = ${orgId}`;
    return row ?? null;
  }
  async upsert(input: { orgId: Id; authKind: TailscaleAuthKind; tailnet: string; secretEnc: string; scopes: string[]; authKeys: boolean; userId: Id }): Promise<IntegrationRow> {
    const [row] = await this.#db<IntegrationRow[]>`
      INSERT INTO runner_tailscale_integrations (org_id, auth_kind, tailnet, secret_enc, scopes, auth_keys, connected_by, verified_at)
      VALUES (${input.orgId}, ${input.authKind}, ${input.tailnet}, ${input.secretEnc}, ${input.scopes}::text[], ${input.authKeys}, ${input.userId}, now())
      ON CONFLICT (org_id) DO UPDATE SET
        auth_kind = EXCLUDED.auth_kind, tailnet = EXCLUDED.tailnet, secret_enc = EXCLUDED.secret_enc, scopes = EXCLUDED.scopes,
        auth_keys = EXCLUDED.auth_keys, connected_by = EXCLUDED.connected_by, connected_at = now(), updated_at = now(), verified_at = now()
      RETURNING *`;
    return row!;
  }
  async connectedOrgs(): Promise<{ orgId: Id; connectedBy: Id | null }[]> {
    return this.#db<{ orgId: Id; connectedBy: Id | null }[]>`SELECT org_id, connected_by FROM runner_tailscale_integrations ORDER BY connected_at`;
  }
  async remove(orgId: Id): Promise<boolean> {
    const rows = await this.#db`DELETE FROM runner_tailscale_integrations WHERE org_id = ${orgId} RETURNING org_id`;
    return rows.length === 1;
  }
}
