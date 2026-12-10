import type { Id, IsoDate, JsonObject } from './primitives.ts';

export const ORG_ROLES = ['member', 'admin', 'owner'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export function roleAtLeast(role: OrgRole, required: OrgRole): boolean {
  return ORG_ROLES.indexOf(role) >= ORG_ROLES.indexOf(required);
}

export interface User {
  id: Id;
  email: string;
  name: string;
  avatarUrl: string | null;
  createdAt: IsoDate;
  title?: string;
  timezone?: string | null;
  statusEmoji?: string | null;
  statusText?: string;
  statusExpiresAt?: IsoDate | null;
  avatarCustom?: boolean;
}

export interface Org {
  id: Id;
  name: string;
  slug: string;
  createdAt: IsoDate;
}

export interface OrgWithRole extends Org {
  role: OrgRole;
}

export interface OrgMember {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  joinedAt: IsoDate;
  user?: User;
}

export type Actor = { kind: 'user'; id: Id } | { kind: 'agent'; id: Id } | { kind: 'system'; id?: undefined };

export type PresenceStatus = 'online' | 'away' | 'offline';

export interface AuditEntry {
  id: Id;
  orgId: Id | null;
  actor: Actor;
  action: string;
  target: string | null;
  data: JsonObject;
  createdAt: IsoDate;
}
