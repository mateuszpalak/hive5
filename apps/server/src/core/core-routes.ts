import type { FastifyInstance } from 'fastify';
import { ProjectRepos } from './project-repos.ts';
import { registerArchivedProjectGuard } from './routes/archived-guard.ts';
import { registerAuditRoute } from './routes/audit.ts';
import type { CoreRoutesDeps } from './routes/deps.ts';
import { registerHealthRoute } from './routes/health.ts';
import { registerInviteRoutes } from './routes/invites.ts';
import { registerMeRoutes } from './routes/me.ts';
import { registerOrgRoutes } from './routes/orgs.ts';
import { registerProjectRepoRoutes } from './routes/project-repos.ts';
import { registerProjectRoutes } from './routes/projects.ts';

export type { CoreRoutesDeps } from './routes/deps.ts';

export async function registerCoreRoutes(app: FastifyInstance, deps: CoreRoutesDeps): Promise<void> {
  const projectRepos = new ProjectRepos(deps.db, deps.repoSources);
  registerArchivedProjectGuard(app, deps.identity);
  registerHealthRoute(app, deps);
  registerMeRoutes(app, deps);
  registerOrgRoutes(app, deps);
  registerInviteRoutes(app, deps);
  registerProjectRoutes(app, deps, projectRepos);
  registerProjectRepoRoutes(app, deps, projectRepos);
  registerAuditRoute(app, deps);
}
