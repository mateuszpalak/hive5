import { roleAtLeast, type AgentRunContext, type Id, type OrgRole } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

/**
 * Who may see an agent run (prompt, transcript, tool results, result)?
 *
 * - the acting user (it ran on their account, with their private memories) and org admins;
 * - runs started from a chat channel / DM: people who can read that channel;
 * - org-level runs (workflow steps, automations, task work) without a channel: org members;
 * - anything else (manual runs, DMs) stays private to the acting user.
 */
export interface RunAccessTarget {
  orgId: Id;
  actingUserId: Id;
  /** executor of a handed-off run — sees what happens on their account (PLAN §5a) */
  executorUserId?: Id | null;
  context: AgentRunContext;
}

export function runChannelId(run: RunAccessTarget): Id | null {
  const c = run.context?.channelId;
  return typeof c === 'string' && c ? c : null;
}

/** Runs any org member may see when they are not tied to a channel. */
export function isOrgLevelRun(run: RunAccessTarget): boolean {
  const c = run.context ?? {};
  return Boolean(c.workflowRunId || c.automationId || c.taskId);
}

export type ChannelReadCheck = (userId: Id, channelId: Id) => Promise<boolean>;

export async function canReadRunWith(run: RunAccessTarget, viewer: { userId: Id; role: OrgRole | null }, canReadChannel: ChannelReadCheck): Promise<boolean> {
  if (!viewer.role) return false;
  if (run.actingUserId === viewer.userId || run.executorUserId === viewer.userId || roleAtLeast(viewer.role, 'admin')) return true;
  const channelId = runChannelId(run);
  if (channelId) return canReadChannel(viewer.userId, channelId).catch(() => false);
  return isOrgLevelRun(run);
}

/** Bound helper for one module context; caches channel checks per call site. */
export function createRunAccess(ctx: Pick<ModuleContext, 'auth' | 'services'>) {
  const channelCheck = (): ChannelReadCheck => {
    const cache = new Map<string, Promise<boolean>>();
    return (userId, channelId) => {
      const key = `${userId}:${channelId}`;
      let p = cache.get(key);
      if (!p) {
        const chat = ctx.services.optional('chat');
        p = chat ? chat.canRead(userId, channelId) : Promise.resolve(false);
        cache.set(key, p);
      }
      return p;
    };
  };

  return {
    async canRead(userId: Id, run: RunAccessTarget, role?: OrgRole | null): Promise<boolean> {
      const r = role === undefined ? await ctx.auth.getOrgRole(userId, run.orgId) : role;
      return canReadRunWith(run, { userId, role: r }, channelCheck());
    },
    /** keep only the runs the viewer may see (order preserved) */
    async filter<T extends RunAccessTarget>(userId: Id, runs: T[], role: OrgRole | null): Promise<T[]> {
      const check = channelCheck();
      const allowed = await Promise.all(runs.map((r) => canReadRunWith(r, { userId, role }, check)));
      return runs.filter((_, i) => allowed[i]);
    },
  };
}

export type RunAccess = ReturnType<typeof createRunAccess>;
