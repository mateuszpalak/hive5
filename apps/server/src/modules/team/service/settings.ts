import { DEFAULT_TEAM_SETTINGS, teamSettingsBodySchema, type Id, type TeamLimitsResponse, type TeamMemberLimits, type TeamSettings } from '@hive/contracts';
import { badRequest, sm, parseRequest } from '../../../sdk.ts';
import * as repo from '../repo.ts';
import type { TeamDeps } from './deps.ts';
import { autoAccepts, availableOf, limitsVisible, windowOf } from './policy.ts';

export function createTeamSettings(deps: Pick<TeamDeps, 'ctx' | 'db' | 'moduleOn' | 'assertModuleOn' | 'latest'>) {
  const { ctx, db, moduleOn, assertModuleOn, latest } = deps;

  return {
    settings: (orgId: Id, userId: Id): Promise<TeamSettings> => repo.getSettings(db, orgId, userId),

    async saveSettings(orgId: Id, userId: Id, body: unknown): Promise<TeamSettings> {
      await assertModuleOn(orgId);
      const patch = parseRequest(teamSettingsBodySchema, body);
      const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
      for (const id of [...(patch.selectedUserIds ?? []), ...(patch.autoAcceptFrom ?? [])]) if (!members.has(id)) throw badRequest(sm('chosenPersonNotMemberOrganization'));
      if (patch.defaultRunner && patch.defaultRunner.startsWith('device:')) {
        const runners = ctx.services.optional('runners');
        if (!runners || !(await runners.resolveDevice(userId, orgId, patch.defaultRunner))) throw badRequest(sm('noAccessChosenDevice'));
      }
      const settings = await repo.saveSettings(db, orgId, userId, patch);
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: userId },
        action: 'team.settings.updated',
        target: userId,
        data: { visibility: settings.visibility, acceptsRequests: settings.acceptsRequests, autoAcceptFrom: settings.autoAcceptFrom.length },
      });
      await ctx.bus.emit('team.settings.changed', { userId, orgId, settings }, { audience: { users: [userId] } });
      return settings;
    },

    async canSeeLimits(orgId: Id, viewerId: Id, userId: Id): Promise<boolean> {
      if (!(await moduleOn(orgId))) return viewerId === userId;
      return limitsVisible(await repo.getSettings(db, orgId, userId), viewerId, userId);
    },

    async limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse> {
      await assertModuleOn(orgId);
      const members = await ctx.identity.listMembers(orgId);
      const settings = await repo.settingsOf(
        db,
        orgId,
        members.map((m) => m.userId),
      );
      const visible = members.filter((m) => limitsVisible(settings.get(m.userId) ?? { ...DEFAULT_TEAM_SETTINGS }, viewerId, m.userId));
      const limits = await latest(visible.map((m) => m.userId));
      const runners = ctx.services.optional('runners');
      const out: TeamMemberLimits[] = [];
      for (const m of visible) {
        const s = settings.get(m.userId) ?? { ...DEFAULT_TEAM_SETTINGS };
        const l = limits.get(m.userId) ?? null;
        const devices = runners ? await runners.devicesOf(m.userId, orgId).catch(() => []) : [];
        out.push({
          userId: m.userId,
          name: m.user.name || m.user.email,
          email: m.user.email,
          avatarUrl: m.user.avatarUrl,
          me: m.userId === viewerId,
          limits: l,
          fiveHour: windowOf(l, 'five_hour'),
          sevenDay: windowOf(l, 'seven_day'),
          available: availableOf(l),
          acceptsRequests: s.acceptsRequests,
          autoAcceptsViewer: m.userId !== viewerId && autoAccepts(s, viewerId, l),
          devices: devices.map((d) => ({ id: d.id, name: d.name, online: d.online })),
          online: ctx.presence.isOnline(m.userId),
        });
      }
      out.sort((a, b) => Number(b.me) - Number(a.me) || (b.available ?? -1) - (a.available ?? -1) || a.name.localeCompare(b.name, 'pl'));
      const candidates = out.filter((x) => !x.me && x.acceptsRequests && (x.available ?? 0) > 0);
      candidates.sort((a, b) => (b.available ?? 0) - (a.available ?? 0) || Number(b.online) - Number(a.online));
      return { members: out, suggestedUserId: candidates[0]?.userId ?? null };
    },
  };
}
