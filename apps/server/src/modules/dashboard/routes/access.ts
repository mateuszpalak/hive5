import {
  PREVIEW_FEATURE_IDS,
  type ConversationResponse,
  type DashboardContributor,
  type Id,
  type InboxContributor,
  type InboxItem,
  type InboxQuery,
  type InboxService,
  type OrgRole,
  type ServerLocale,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../../sdk.ts';
import { badRequest, notFound, sm } from '../../../sdk.ts';
import { CONTRIBUTOR_TIMEOUT_MS, withTimeout } from '../aggregate.ts';
import { applyState, collapseItems } from '../inbox.ts';
import { createInboxRepo, type InboxRepo } from '../inbox-repo.ts';
import { agentActivitySource, decisionsSource, draftsSource, remindersSource, threadsSource } from '../inbox-sources.ts';
import { remindersService } from '../shims.ts';
import { viewerLocale } from '../locale.ts';

const BUILTIN_ALIASES: Record<string, string[]> = { reminders: ['chat.reminders'] };

export type InboxRoutes = ReturnType<typeof inboxRoutes>;

export function inboxRoutes(ctx: ModuleContext, dashboardContributors: () => DashboardContributor[]) {
  const repo = createInboxRepo(ctx.db);
  const collect = inboxCollector(ctx, repo, dashboardContributors);

  async function requireInbox(req: FastifyRequest): Promise<{ orgId: Id; userId: Id; role: OrgRole; locale: ServerLocale }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const features = ctx.services.optional('features');
    if (
      features &&
      !(await features.isEnabled(PREVIEW_FEATURE_IDS.inbox, {
        orgId: org.id,
        userId: user.id,
      }))
    ) {
      const orgOn = await features.isOrgEnabled(PREVIEW_FEATURE_IDS.inbox, org.id).catch(() => true);
      throw notFound(orgOn ? sm('inboxTurnedOff') : sm('inboxTurnedOffByAdmin'));
    }
    return { orgId: org.id, userId: user.id, role: org.role, locale: await viewerLocale(ctx, req, user.id) };
  }

  async function checkProject(orgId: Id, projectId: Id | undefined): Promise<void> {
    if (!projectId) return;
    const p = await ctx.identity.getProject(projectId);
    if (!p || p.orgId !== orgId) throw badRequest(sm('unknownProject'));
  }

  const changed = (userId: Id, conversationId?: string) =>
    void ctx.bus.emit('inbox.changed', { userId, ...(conversationId ? { conversationId } : {}) }, { audience: { users: [userId] } }).catch(() => {});

  async function channelAccess(orgId: Id, userId: Id, channelId: Id): Promise<{ channel: ConversationResponse['channel']; canWrite: boolean }> {
    const [c] = await ctx.db<
      {
        id: Id;
        orgId: Id;
        name: string;
        kind: string;
        projectId: Id | null;
        archivedAt: string | null;
        member: boolean;
      }[]
    >`
      SELECT c.id, c.org_id, c.name, c.kind, c.project_id, c.archived_at,
             EXISTS (SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = ${userId}) AS member
      FROM chat_channels c WHERE c.id = ${channelId}`;
    if (!c || c.orgId !== orgId) throw notFound(sm('conversationNotFound'));
    const chat = ctx.services.optional('chat');
    const canRead = chat ? await chat.canRead(userId, channelId) : c.kind === 'public' || c.member;
    if (!canRead) throw notFound(sm('conversationNotFound'));
    const canWrite = chat ? await chat.canWrite(userId, channelId) : !c.archivedAt && (c.member || c.kind === 'public');
    return {
      channel: { id: c.id, name: c.name, kind: c.kind, projectId: c.projectId },
      canWrite,
    };
  }

  const member = { preHandler: ctx.auth.requireOrgRole('member') };

  return { ctx, repo, collect, requireInbox, checkProject, changed, channelAccess, member };
}

function inboxCollector(ctx: ModuleContext, repo: InboxRepo, dashboardContributors: () => DashboardContributor[]) {
  const registered = new Map<string, InboxContributor>();
  const service: InboxService = {
    register(c) {
      registered.set(c.id, c);
    },
  };
  ctx.services.provide('inbox', service);

  const onError = (id: string, err: unknown) => ctx.log.warn({ err, contributor: id }, 'inbox source failed');
  const builtins: InboxContributor[] = [
    decisionsSource(ctx.db, dashboardContributors, (id, err) => ctx.log.warn({ err, contributor: id }, 'dashboard contributor failed (inbox)')),
    threadsSource(ctx.db),
    agentActivitySource(ctx.db),
    draftsSource(ctx.db, repo),
    remindersSource(ctx.db, () => remindersService(ctx), repo),
  ];

  function sources(): InboxContributor[] {
    const replaced = (id: string) => registered.has(id) || (BUILTIN_ALIASES[id] ?? []).some((a) => registered.has(a));
    return [...builtins.filter((b) => !replaced(b.id)), ...registered.values()];
  }

  async function collect(q: Omit<InboxQuery, 'filter' | 'before' | 'limit'>): Promise<{ items: InboxItem[]; unavailable: string[] }> {
    const query: InboxQuery = { ...q, filter: 'all', before: null, limit: 500 };
    const results = await Promise.all(
      sources().map(async (s) => {
        try {
          return {
            id: s.id,
            items: await withTimeout(s.collect(query), CONTRIBUTOR_TIMEOUT_MS),
          };
        } catch (err) {
          onError(s.id, err);
          return { id: s.id, items: null };
        }
      }),
    );
    const collapsed = collapseItems(results.map((r) => r.items ?? []));
    const states = await repo.states(q.orgId, q.userId);
    return {
      items: applyState(collapsed, states),
      unavailable: results.filter((r) => r.items === null).map((r) => r.id),
    };
  }

  return collect;
}
