import type { Handoff, Id, TeamLimitsResponse, TeamService, TeamSettings } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { createTeamDeps } from './service/deps.ts';
import { createHandoffLifecycle } from './service/finish.ts';
import { createHandoffRequests } from './service/handoffs.ts';
import { createTeamSettings } from './service/settings.ts';
import { createSourceResolver } from './service/source.ts';
import { createHandoffStarter } from './service/start.ts';

export { autoAccepts, availableOf, handoffRequestMessage, limitsVisible } from './service/policy.ts';

export interface TeamServiceImpl extends TeamService {
  settings(orgId: Id, userId: Id): Promise<TeamSettings>;
  saveSettings(orgId: Id, userId: Id, body: unknown): Promise<TeamSettings>;
  limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse>;
  list(orgId: Id, userId: Id, box: 'incoming' | 'outgoing' | 'all', statuses?: Handoff['status'][]): Promise<Handoff[]>;
  get(id: Id, viewerId: Id): Promise<Handoff>;
  create(orgId: Id, requesterId: Id, body: unknown): Promise<Handoff>;
  decide(id: Id, executorId: Id, body: unknown): Promise<Handoff>;
  cancel(id: Id, userId: Id): Promise<Handoff>;
  onRunFinished(input: { runId: Id; status: string; result: string | null; error: string | null }): Promise<void>;
  sweep(): Promise<void>;
}

export function createTeamService(ctx: ModuleContext): TeamServiceImpl {
  const deps = createTeamDeps(ctx);
  const { accept } = createHandoffStarter(deps);
  const resolveSource = createSourceResolver(ctx);

  const service: TeamServiceImpl = {
    ...createTeamSettings(deps),
    ...createHandoffRequests({ ...deps, resolveSource, accept }),
    ...createHandoffLifecycle({ ...deps, limits: (orgId, viewerId) => service.limits(orgId, viewerId) }),

    async pendingFor(orgId, userId) {
      if (!(await deps.moduleOn(orgId))) return [];
      return service.list(orgId, userId, 'incoming', ['pending']);
    },
  };
  return service;
}
