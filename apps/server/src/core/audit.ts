import type { Actor, Id, JsonObject } from '@hive/contracts';
import type { Queryable } from './db.ts';

export interface AuditInput {
  orgId: Id | null;
  actor: Actor;
  action: string;
  target?: string | null;
  data?: JsonObject;
  ip?: string | null;
}

export type AuditFn = (entry: AuditInput) => Promise<void>;

export async function writeAudit(db: Queryable, entry: AuditInput): Promise<void> {
  await db`
    INSERT INTO audit_log (org_id, actor_kind, actor_id, action, target, data, ip)
    VALUES (${entry.orgId}, ${entry.actor.kind}, ${entry.actor.id ?? null}, ${entry.action},
            ${entry.target ?? null}, ${db.json(entry.data ?? {})}, ${entry.ip ?? null})`;
}
