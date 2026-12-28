import { roleAtLeast, type AgentRun, type AgentRunContext, type ChatService, type Id, type OrgRole, type RunPrivateView } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';

export interface RunAccessTarget {
  id?: Id;
  orgId: Id;
  agentId?: Id;
  actingUserId: Id;
  executorUserId?: Id | null;
  context: AgentRunContext;
}

export type RunAccessLevel = 'content' | RunPrivateView | 'none';

export function runChannelId(run: RunAccessTarget): Id | null {
  const c = run.context?.channelId;
  return typeof c === 'string' && c ? c : null;
}

export function isOrgLevelRun(run: RunAccessTarget): boolean {
  const c = run.context ?? {};
  return Boolean(c.workflowRunId || c.automationId || c.taskId);
}

export function runParticipants(run: { actingUserId: Id; executorUserId?: Id | null }): Id[] {
  return [...new Set([run.actingUserId, ...(run.executorUserId ? [run.executorUserId] : [])])];
}

export interface RunShareTargets {
  userIds: Set<Id>;
  channelIds: Id[];
}

export async function loadRunShareTargets(db: Queryable, runIds: Id[]): Promise<Map<Id, RunShareTargets>> {
  const out = new Map<Id, RunShareTargets>();
  if (runIds.length === 0) return out;
  const rows = await db<{ runId: Id; sharedWithUserId: Id | null; channelId: Id | null }[]>`
    SELECT run_id, shared_with_user_id, channel_id FROM agent_run_shares WHERE run_id = ANY(${[...new Set(runIds)]}::uuid[])`;
  for (const r of rows) {
    let t = out.get(r.runId);
    if (!t) out.set(r.runId, (t = { userIds: new Set(), channelIds: [] }));
    if (r.sharedWithUserId) t.userIds.add(r.sharedWithUserId);
    if (r.channelId) t.channelIds.push(r.channelId);
  }
  return out;
}

export async function sharesGrant(targets: RunShareTargets | undefined, userId: Id, readsChannel: (channelId: Id) => Promise<boolean>): Promise<boolean> {
  if (!targets) return false;
  if (targets.userIds.has(userId)) return true;
  for (const channelId of targets.channelIds) if (await readsChannel(channelId).catch(() => false)) return true;
  return false;
}

export type ChannelReadCheck = (userId: Id, channelId: Id) => Promise<{ canRead: boolean; direct: boolean }>;

export interface RunAccessDeps {
  checkChannel: ChannelReadCheck;
  agentOwner?: (agentId: Id) => Promise<Id | null>;
  shared?: (run: RunAccessTarget, userId: Id) => Promise<boolean>;
}

export async function runAccessLevelWith(run: RunAccessTarget, viewer: { userId: Id; role: OrgRole | null }, deps: RunAccessDeps): Promise<RunAccessLevel> {
  if (!viewer.role) return 'none';
  if (run.actingUserId === viewer.userId || run.executorUserId === viewer.userId) return 'content';
  const channelId = runChannelId(run);
  const ch = channelId ? await deps.checkChannel(viewer.userId, channelId).catch(() => ({ canRead: false, direct: true })) : null;
  if (ch?.direct && ch.canRead) return 'content';
  if (!ch?.direct && deps.shared && (await deps.shared(run, viewer.userId).catch(() => false))) return 'content';
  if (roleAtLeast(viewer.role, 'admin')) return 'usage';
  if (run.agentId && deps.agentOwner && (await deps.agentOwner(run.agentId).catch(() => null)) === viewer.userId) return 'usage';
  if (ch && !ch.direct && ch.canRead) return 'status';
  if (!channelId && isOrgLevelRun(run)) return 'status';
  return 'none';
}

const PRIVATE_CONTEXT_KEYS = ['projectId', 'taskId', 'workflowRunId', 'workflowNodeId', 'automationId', 'channelId', 'threadId', 'trigger', 'provenance'] as const;

export function redactRun<T extends AgentRun>(run: T, view: RunPrivateView): T {
  const kept: Record<string, unknown> = {};
  for (const key of PRIVATE_CONTEXT_KEYS) if (run.context?.[key] !== undefined) kept[key] = run.context[key];
  const context = kept as AgentRunContext;
  const cwd = 'cwd' in run ? { cwd: null } : {};
  const branch = 'branch' in run ? { branch: null } : {};
  const repoName = 'repoName' in run ? { repoName: null } : {};
  return { ...run, ...cwd, ...branch, ...repoName, prompt: '', result: null, error: view === 'usage' ? run.error : null, context, privateView: view };
}

async function channelAccess(chat: ChatService, userId: Id, channelId: Id): Promise<{ canRead: boolean; direct: boolean }> {
  const channel = await chat.getChannel(channelId).catch(() => null);
  if (!channel) return { canRead: false, direct: true };
  if (channel.kind === 'dm' || channel.kind === 'group_dm') {
    const members = await chat.getChannelUserIds(channelId).catch(() => [] as Id[]);
    return { canRead: members.includes(userId), direct: true };
  }
  return { canRead: await chat.canRead(userId, channelId).catch(() => false), direct: false };
}

export async function runContentAudience(ctx: Pick<ModuleContext, 'services' | 'db'>, run: RunAccessTarget & { id: Id }): Promise<({ users: Id[] } | { channel: Id })[]> {
  const participants = { users: runParticipants(run) };
  const channelId = runChannelId(run);
  const channel = channelId
    ? await ctx.services
        .optional('chat')
        ?.getChannel(channelId)
        .catch(() => null)
    : null;
  if (channelId && !channel) return [participants];
  if (channel && (channel.kind === 'dm' || channel.kind === 'group_dm')) return [participants, { channel: channel.id }];
  const shares = (await loadRunShareTargets(ctx.db, [run.id])).get(run.id);
  if (!shares) return [participants];
  return [participants, { users: [...shares.userIds] }, ...shares.channelIds.map((id) => ({ channel: id }))];
}

export function createRunAccess(ctx: Pick<ModuleContext, 'auth' | 'services' | 'db'>) {
  const deps = (runIds: Id[] = []): RunAccessDeps => {
    const channels = new Map<string, Promise<{ canRead: boolean; direct: boolean }>>();
    const owners = new Map<Id, Promise<Id | null>>();
    let shares: Promise<Map<Id, RunShareTargets>> | null = null;
    const checkChannel: ChannelReadCheck = (userId, channelId) => {
      const key = `${userId}:${channelId}`;
      let p = channels.get(key);
      if (!p) {
        const chat = ctx.services.optional('chat');
        p = chat ? channelAccess(chat, userId, channelId) : Promise.resolve({ canRead: false, direct: true });
        channels.set(key, p);
      }
      return p;
    };
    return {
      checkChannel,
      agentOwner: (agentId) => {
        let p = owners.get(agentId);
        if (!p) {
          p = ctx.db<{ ownerId: Id | null }[]>`SELECT coalesce(owner_id, author_id) AS owner_id FROM agents WHERE id = ${agentId}`.then((r) => r[0]?.ownerId ?? null);
          owners.set(agentId, p);
        }
        return p;
      },
      shared: async (run, userId) => {
        if (!run.id) return false;
        shares ??= loadRunShareTargets(ctx.db, runIds.includes(run.id) ? runIds : [...runIds, run.id]);
        let targets = (await shares).get(run.id);
        if (!targets && !runIds.includes(run.id)) targets = (await loadRunShareTargets(ctx.db, [run.id])).get(run.id);
        return sharesGrant(targets, userId, async (channelId) => (await checkChannel(userId, channelId)).canRead);
      },
    };
  };
  const runIds = (runs: RunAccessTarget[]): Id[] => runs.flatMap((r) => (r.id ? [r.id] : []));
  const roleOf = async (userId: Id, orgId: Id, role: OrgRole | null | undefined) => (role === undefined ? await ctx.auth.getOrgRole(userId, orgId) : role);

  return {
    async isDirect(run: RunAccessTarget): Promise<boolean> {
      const channelId = runChannelId(run);
      return channelId !== null && (await deps().checkChannel(run.actingUserId, channelId)).direct;
    },
    async canRead(userId: Id, run: RunAccessTarget, role?: OrgRole | null): Promise<boolean> {
      return (await runAccessLevelWith(run, { userId, role: await roleOf(userId, run.orgId, role) }, deps())) === 'content';
    },
    async level(userId: Id, run: RunAccessTarget, role?: OrgRole | null): Promise<RunAccessLevel> {
      return runAccessLevelWith(run, { userId, role: await roleOf(userId, run.orgId, role) }, deps());
    },
    async filter<T extends RunAccessTarget>(userId: Id, runs: T[], role: OrgRole | null): Promise<T[]> {
      const d = deps(runIds(runs));
      const levels = await Promise.all(runs.map((r) => runAccessLevelWith(r, { userId, role }, d)));
      return runs.filter((_, i) => levels[i] === 'content');
    },
    async levels<T extends RunAccessTarget>(userId: Id, runs: T[], role: OrgRole | null): Promise<{ run: T; level: Exclude<RunAccessLevel, 'none'> }[]> {
      const d = deps(runIds(runs));
      const levels = await Promise.all(runs.map((r) => runAccessLevelWith(r, { userId, role }, d)));
      return runs.flatMap((run, i) => {
        const level = levels[i]!;
        return level === 'none' ? [] : [{ run, level }];
      });
    },
    async levelsWithoutPrivilege<T extends RunAccessTarget>(memberId: Id, runs: T[]): Promise<{ run: T; level: 'content' | 'status' }[]> {
      const { checkChannel, shared } = deps(runIds(runs));
      const asPlainMember: RunAccessDeps = { checkChannel, ...(shared ? { shared } : {}) };
      const levels = await Promise.all(runs.map((r) => runAccessLevelWith(r, { userId: memberId, role: 'member' }, asPlainMember)));
      return runs.flatMap((run, i) => {
        const level = levels[i];
        return level === 'content' || level === 'status' ? [{ run, level }] : [];
      });
    },
  };
}

export type RunAccess = ReturnType<typeof createRunAccess>;
