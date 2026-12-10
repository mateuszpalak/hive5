import { randomUUID } from 'node:crypto';
import type { Handoff, Id, JsonObject, ProviderLimits } from '@hive/contracts';
import type { ModuleContext, Localizable, ServerMessage } from '../../../sdk.ts';
import { HttpError, sm, renderLocalizable, renderServerMessage } from '../../../sdk.ts';
import * as repo from '../repo.ts';
import { PROVIDER } from './policy.ts';

export type TeamDeps = ReturnType<typeof createTeamDeps>;

export function createTeamDeps(ctx: ModuleContext) {
  const { db } = ctx;

  async function moduleOn(orgId: Id): Promise<boolean> {
    return (await ctx.services.optional('modules')?.isEnabled(orgId, 'team')) ?? true;
  }
  async function assertModuleOn(orgId: Id): Promise<void> {
    if (!(await moduleOn(orgId))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'team' }), { module: 'team' });
  }

  async function agentName(agentId: Id | null): Promise<string | null> {
    if (!agentId) return null;
    return (
      (
        await ctx.services
          .optional('agents')
          ?.getAgent(agentId)
          .catch(() => null)
      )?.name ?? null
    );
  }

  async function view(row: repo.HandoffRow): Promise<Handoff> {
    return repo.toHandoff(row, await agentName(row.agentId));
  }

  async function notify(userId: Id, n: { title: Localizable; body: Localizable; link: string; kind?: 'agent' | 'approval' | 'system' }): Promise<void> {
    const locale = await ctx.identity.localeOf(userId);
    const title = renderLocalizable(locale, n.title);
    const body = renderLocalizable(locale, n.body);
    await ctx.bus.emit(
      'notification',
      { notification: { id: randomUUID(), kind: n.kind ?? 'agent', title, body, link: n.link, createdAt: new Date().toISOString() } },
      { audience: { users: [userId] } },
    );
  }

  async function dm(orgId: Id, from: Id, to: Id, message: ServerMessage, forSender?: ServerMessage): Promise<void> {
    const chat = ctx.services.optional('chat');
    if (!chat) return;
    try {
      const { channelId } = await chat.ensureDirectChannel({
        orgId,
        members: [
          { kind: 'user', id: from },
          { kind: 'user', id: to },
        ],
        createdBy: from,
      });
      const asJson = (m: ServerMessage): JsonObject => (m.params ? { key: m.key, params: { ...m.params } } : { key: m.key });
      const metadata: JsonObject = { team: 'handoff', i18n: asJson(message), ...(forSender && from !== to ? { i18nFor: { [from]: asJson(forSender) } } : {}) };
      await chat.postMessage({ channelId, author: { kind: 'system' }, body: renderServerMessage('en', message), orgId, onBehalfOf: from, metadata });
    } catch (err) {
      ctx.log.warn({ err }, 'handoff DM failed');
    }
  }

  async function emit(row: repo.HandoffRow): Promise<Handoff> {
    const h = await view(row);
    await ctx.bus.emit('team.handoff.changed', { handoff: h }, { audience: { users: [...new Set([row.requesterId, row.executorId])] } });
    return h;
  }

  async function latest(userIds: Id[]): Promise<Map<Id, ProviderLimits>> {
    const providers = ctx.services.optional('providers');
    if (!providers) return new Map();
    return providers.latestLimits(userIds, PROVIDER).catch(() => new Map<Id, ProviderLimits>());
  }

  return { ctx, db, moduleOn, assertModuleOn, view, notify, dm, emit, latest };
}
