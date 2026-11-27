import { roleAtLeast, type AgentRunContext, type ChatService, type Id, type OrgRole } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

/**
 * Who may see an agent run (prompt, transcript, tool results, result)?
 *
 * - the acting user (it ran on their account, with their private memories) and the executor;
 * - runs started from a private conversation (DM / group DM, PLQ-414): only its members — org
 *   admins do NOT see the content (prompt, transcript, tool output) of other people's private
 *   conversations; they keep usage and cost (`/runs/:id/usage`, usage reports);
 * - runs started from a channel: people who can read that channel, and org admins;
 * - org-level runs (workflow steps, automations, task work) without a channel: org members;
 * - anything else (manual runs) stays private to the acting user (and org admins).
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

/** Can the user read the channel, and is it a private conversation (DM / group DM)? */
export type ChannelReadCheck = (userId: Id, channelId: Id) => Promise<{ canRead: boolean; direct: boolean }>;

export async function canReadRunWith(run: RunAccessTarget, viewer: { userId: Id; role: OrgRole | null }, checkChannel: ChannelReadCheck): Promise<boolean> {
  if (!viewer.role) return false;
  if (run.actingUserId === viewer.userId || run.executorUserId === viewer.userId) return true;
  const admin = roleAtLeast(viewer.role, 'admin');
  const channelId = runChannelId(run);
  if (channelId) {
    const ch = await checkChannel(viewer.userId, channelId).catch(() => ({ canRead: false, direct: true }));
    // PLQ-414: someone else's private conversation stays private — admins included
    if (ch.direct) return ch.canRead;
    return admin || ch.canRead;
  }
  return admin || isOrgLevelRun(run);
}

/** a DM / group DM is readable only by its members (never through an admin override) */
async function channelAccess(chat: ChatService, userId: Id, channelId: Id): Promise<{ canRead: boolean; direct: boolean }> {
  const channel = await chat.getChannel(channelId).catch(() => null);
  if (!channel) return { canRead: false, direct: true };
  if (channel.kind === 'dm' || channel.kind === 'group_dm') {
    const members = await chat.getChannelUserIds(channelId).catch(() => [] as Id[]);
    return { canRead: members.includes(userId), direct: true };
  }
  return { canRead: await chat.canRead(userId, channelId).catch(() => false), direct: false };
}

/** Bound helper for one module context; caches channel checks per call site. */
export function createRunAccess(ctx: Pick<ModuleContext, 'auth' | 'services'>) {
  const channelCheck = (): ChannelReadCheck => {
    const cache = new Map<string, Promise<{ canRead: boolean; direct: boolean }>>();
    return (userId, channelId) => {
      const key = `${userId}:${channelId}`;
      let p = cache.get(key);
      if (!p) {
        const chat = ctx.services.optional('chat');
        p = chat ? channelAccess(chat, userId, channelId) : Promise.resolve({ canRead: false, direct: true });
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
