import { z } from 'zod';
import type { Agent, AgentPermissionMode } from './agents.ts';

export interface AgentPendingAccess {
  version: string;
  permissions: AgentPermissionMode | null;
  skills: string[];
  apps: string[];
}

export type AgentAccess = Pick<Agent, 'permissions' | 'skills' | 'apps'>;

const PERMISSION_RANK: Record<AgentPermissionMode, number> = { read_only: 0, ask_first: 1, full: 2 };

export const agentPendingAccessSchema = z.object({
  version: z.string().max(80),
  permissions: z.enum(['read_only', 'ask_first', 'full']).nullable(),
  skills: z.array(z.string().max(200)).max(500),
  apps: z.array(z.string().max(200)).max(500),
});

export const decideAgentAccessBodySchema = z.object({ decision: z.enum(['accept', 'dismiss']), pending: agentPendingAccessSchema });
export type DecideAgentAccessBody = z.infer<typeof decideAgentAccessBodySchema>;

const missingFrom = (current: readonly string[], wanted: readonly string[]): string[] => [...new Set(wanted)].filter((slug) => !current.includes(slug));

export function pendingAccessOf(
  current: AgentAccess,
  wanted: { version: string; permissions: AgentPermissionMode | null; skills: readonly string[]; apps: readonly string[] },
): AgentPendingAccess | null {
  const permissions = wanted.permissions && PERMISSION_RANK[wanted.permissions] > PERMISSION_RANK[current.permissions] ? wanted.permissions : null;
  const skills = missingFrom(current.skills, wanted.skills);
  const apps = missingFrom(current.apps, wanted.apps);
  return permissions || skills.length || apps.length ? { version: wanted.version, permissions, skills, apps } : null;
}

export function withoutPendingAccess(current: AgentAccess, wanted: AgentAccess): AgentAccess {
  return {
    permissions: PERMISSION_RANK[wanted.permissions] > PERMISSION_RANK[current.permissions] ? current.permissions : wanted.permissions,
    skills: wanted.skills.filter((slug) => current.skills.includes(slug)),
    apps: wanted.apps.filter((slug) => current.apps.includes(slug)),
  };
}

export function withPendingAccess(current: AgentAccess, pending: AgentPendingAccess): AgentAccess {
  return {
    permissions: pending.permissions && PERMISSION_RANK[pending.permissions] > PERMISSION_RANK[current.permissions] ? pending.permissions : current.permissions,
    skills: [...current.skills, ...missingFrom(current.skills, pending.skills)],
    apps: [...current.apps, ...missingFrom(current.apps, pending.apps)],
  };
}

export function samePendingAccess(a: AgentPendingAccess, b: AgentPendingAccess): boolean {
  const key = (p: AgentPendingAccess) => JSON.stringify([p.version, p.permissions, [...p.skills].sort(), [...p.apps].sort()]);
  return key(a) === key(b);
}
