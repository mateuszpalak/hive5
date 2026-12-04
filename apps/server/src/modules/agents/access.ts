import { roleAtLeast, type AgentRun, type AgentRunContext, type ChatService, type Id, type OrgRole, type RunPrivateView } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';

/**
 * Who may see an agent run? (D66, PLQ-607: run content only for its participants; D11 for DMs)
 *
 * The **content** of a run (prompt, transcript, tool calls and results, result, activity, diffs,
 * reviews, decisions, plans, the live `agent.run:<id>` stream) is readable only by:
 * - the acting user (it ran on their account, with their private memories; the payer, D9);
 * - the executor of a handed-off run (PLAN §5a);
 * - for a run from a private conversation (DM / group DM): the conversation's members (D11);
 * - anyone `runSharedWith` grants (the run sharing of PLQ-604 PR 3 extends that one hook).
 *
 * Nobody else reads it: not org admins, not the agent's owner, not the readers of the channel the
 * agent answered in (its reply stays a channel message, the work behind it does not), and no
 * "org-level run" rule for tasks, workflow steps and automations any more.
 *
 * Others see that the run exists, without its content (`RunPrivateView`):
 * - `usage`: org admins and the agent's owner see status, error, usage and cost of every run (d1);
 * - `status`: readers of the (non-private) channel the run answered in, and org members for runs
 *   of tasks, workflow steps and automations, see that it ran and its status (b1, c1).
 */
export interface RunAccessTarget {
  /** the sharing hook looks the run up by it */
  id?: Id;
  orgId: Id;
  /** the agent's owner sees usage and cost of its runs */
  agentId?: Id;
  actingUserId: Id;
  /** executor of a handed-off run: sees what happens on their account (PLAN §5a) */
  executorUserId?: Id | null;
  context: AgentRunContext;
}

/** what a viewer gets of one run: everything, a view without content, or nothing */
export type RunAccessLevel = 'content' | RunPrivateView | 'none';

export function runChannelId(run: RunAccessTarget): Id | null {
  const c = run.context?.channelId;
  return typeof c === 'string' && c ? c : null;
}

/** Runs of tasks, workflow steps and automations: org members see that they ran (not their content). */
export function isOrgLevelRun(run: RunAccessTarget): boolean {
  const c = run.context ?? {};
  return Boolean(c.workflowRunId || c.automationId || c.taskId);
}

/** The people a run's events with content belong to (`agent.run.finished`, the status line it set). */
export function runParticipants(run: { actingUserId: Id; executorUserId?: Id | null }): Id[] {
  return [...new Set([run.actingUserId, ...(run.executorUserId ? [run.executorUserId] : [])])];
}

/**
 * THE hook for explicit grants of a run's content beyond its participants. PLQ-604 PR 3 ("Share"
 * a run with a person or a channel, migration 285) answers it from its table; until then nobody is
 * granted anything. Every content check goes through it (routes, live topic, summaries,
 * automation triggers), so extending this one function is enough.
 */
export async function runSharedWith(_db: Queryable, _run: RunAccessTarget, _userId: Id): Promise<boolean> {
  return false;
}

/** Can the user read the channel, and is it a private conversation (DM / group DM)? */
export type ChannelReadCheck = (userId: Id, channelId: Id) => Promise<{ canRead: boolean; direct: boolean }>;

export interface RunAccessDeps {
  checkChannel: ChannelReadCheck;
  /** the agent's owner (sees usage and cost of its runs, never their content) */
  agentOwner?: (agentId: Id) => Promise<Id | null>;
  shared?: (run: RunAccessTarget, userId: Id) => Promise<boolean>;
}

export async function runAccessLevelWith(run: RunAccessTarget, viewer: { userId: Id; role: OrgRole | null }, deps: RunAccessDeps): Promise<RunAccessLevel> {
  if (!viewer.role) return 'none';
  if (run.actingUserId === viewer.userId || run.executorUserId === viewer.userId) return 'content';
  const channelId = runChannelId(run);
  const ch = channelId ? await deps.checkChannel(viewer.userId, channelId).catch(() => ({ canRead: false, direct: true })) : null;
  // D11: the members of a private conversation read its runs
  if (ch?.direct && ch.canRead) return 'content';
  if (deps.shared && (await deps.shared(run, viewer.userId).catch(() => false))) return 'content';
  if (roleAtLeast(viewer.role, 'admin')) return 'usage';
  if (run.agentId && deps.agentOwner && (await deps.agentOwner(run.agentId).catch(() => null)) === viewer.userId) return 'usage';
  if (ch && !ch.direct && ch.canRead) return 'status';
  if (!channelId && isOrgLevelRun(run)) return 'status';
  return 'none';
}

/** context keys that say where a run belongs, without what it was about */
const PRIVATE_CONTEXT_KEYS = ['projectId', 'taskId', 'workflowRunId', 'workflowNodeId', 'automationId', 'channelId', 'threadId', 'trigger', 'provenance'] as const;

/**
 * A run as someone without access to its content sees it: no prompt, result, title, transcript
 * or attachments; the error only with the `usage` view (admins, the agent's owner).
 */
export function redactRun<T extends AgentRun>(run: T, view: RunPrivateView): T {
  const kept: Record<string, unknown> = {};
  for (const key of PRIVATE_CONTEXT_KEYS) if (run.context?.[key] !== undefined) kept[key] = run.context[key];
  const context = kept as AgentRunContext;
  // the working directory names the task / project checkout: a detail of the work, not of the run
  const cwd = 'cwd' in run ? { cwd: null } : {};
  return { ...run, ...cwd, prompt: '', result: null, error: view === 'usage' ? run.error : null, context, privateView: view };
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

/** Bound helper for one module context; caches channel and owner checks per call. */
export function createRunAccess(ctx: Pick<ModuleContext, 'auth' | 'services' | 'db'>) {
  const deps = (): RunAccessDeps => {
    const channels = new Map<string, Promise<{ canRead: boolean; direct: boolean }>>();
    const owners = new Map<Id, Promise<Id | null>>();
    return {
      checkChannel: (userId, channelId) => {
        const key = `${userId}:${channelId}`;
        let p = channels.get(key);
        if (!p) {
          const chat = ctx.services.optional('chat');
          p = chat ? channelAccess(chat, userId, channelId) : Promise.resolve({ canRead: false, direct: true });
          channels.set(key, p);
        }
        return p;
      },
      agentOwner: (agentId) => {
        let p = owners.get(agentId);
        if (!p) {
          p = ctx.db<{ ownerId: Id | null }[]>`SELECT coalesce(owner_id, author_id) AS owner_id FROM agents WHERE id = ${agentId}`.then((r) => r[0]?.ownerId ?? null);
          owners.set(agentId, p);
        }
        return p;
      },
      shared: (run, userId) => runSharedWith(ctx.db, run, userId),
    };
  };
  const roleOf = async (userId: Id, orgId: Id, role: OrgRole | null | undefined) => (role === undefined ? await ctx.auth.getOrgRole(userId, orgId) : role);

  return {
    /** may the user read the run's content (prompt, transcript, result, live stream)? */
    async canRead(userId: Id, run: RunAccessTarget, role?: OrgRole | null): Promise<boolean> {
      return (await runAccessLevelWith(run, { userId, role: await roleOf(userId, run.orgId, role) }, deps())) === 'content';
    },
    /** content, a view without content (`usage` / `status`), or nothing */
    async level(userId: Id, run: RunAccessTarget, role?: OrgRole | null): Promise<RunAccessLevel> {
      return runAccessLevelWith(run, { userId, role: await roleOf(userId, run.orgId, role) }, deps());
    },
    /** keep only the runs whose content the viewer may read (order preserved) */
    async filter<T extends RunAccessTarget>(userId: Id, runs: T[], role: OrgRole | null): Promise<T[]> {
      const d = deps();
      const levels = await Promise.all(runs.map((r) => runAccessLevelWith(r, { userId, role }, d)));
      return runs.filter((_, i) => levels[i] === 'content');
    },
    /** each run the viewer may see at all, with what they may see of it (order preserved) */
    async levels<T extends RunAccessTarget>(userId: Id, runs: T[], role: OrgRole | null): Promise<{ run: T; level: Exclude<RunAccessLevel, 'none'> }[]> {
      const d = deps();
      const levels = await Promise.all(runs.map((r) => runAccessLevelWith(r, { userId, role }, d)));
      return runs.flatMap((run, i) => {
        const level = levels[i]!;
        return level === 'none' ? [] : [{ run, level }];
      });
    },
  };
}

export type RunAccess = ReturnType<typeof createRunAccess>;
