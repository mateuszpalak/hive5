import type { Id, SentryRead, SentryService } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { connectedSentry, SentryReadError, type SentryClient } from './client.ts';
import { legacyRows } from './mapping.ts';
import { findDeploy, readReleaseHealth } from './releases.ts';

export function createSentryService(ctx: ModuleContext): SentryService {
  async function read<T>(orgId: Id, work: (sentry: SentryClient) => Promise<T>): Promise<SentryRead<T>> {
    const sentry = await connectedSentry(ctx, orgId);
    if (!sentry) return { ok: false, reason: 'not_connected', retryAt: null };
    try {
      return { ok: true, value: await work(sentry) };
    } catch (err) {
      if (err instanceof SentryReadError) return { ok: false, reason: err.reason, retryAt: err.retryAt };
      throw err;
    }
  }

  return {
    isConnected: async (orgId) => (await connectedSentry(ctx, orgId)) !== null,

    async projectOf(orgId, { projectId, repo }) {
      const repos = await ctx.identity.listProjectRepos(projectId);
      const own = repos.find((r) => r.githubRepo?.toLowerCase() === repo.toLowerCase());
      if (own?.sentryProject) return own.sentryProject;
      if (repos.length > 1 && repos.some((r) => r.sentryProject)) return null;
      const project = await ctx.identity.getProject(projectId);
      const named = project?.settings['sentryProject'];
      if (typeof named === 'string' && named.trim()) return named.trim();
      const legacy = (await legacyRows(ctx, orgId)).filter((r) => r.projectId === projectId);
      return legacy.length === 1 ? legacy[0]!.sentryProject : null;
    },

    deployOf: (orgId, input) => read(orgId, (sentry) => findDeploy(sentry, input)),
    releaseHealth: (orgId, input) => read(orgId, (sentry) => readReleaseHealth(sentry, input)),
  };
}
