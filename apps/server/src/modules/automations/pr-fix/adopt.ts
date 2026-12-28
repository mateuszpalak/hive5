import { resolveRunPayer, uuidOrNull, type AgentRun, type AgentWorkAtCommit, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { PullRef } from './feedback.ts';
import type { FixRow, FixStore, SwitchRow } from './store.ts';

const COMMIT_TIME_MARGIN_MS = 2 * 60_000;

interface AgentPull {
  run: AgentRun;
  projectId: Id;
  payerId: Id;
  consent: SwitchRow;
}

export interface Adoption {
  existingOrAdoptable(orgId: Id, pull: PullRef): Promise<boolean>;
  adopt(orgId: Id, pull: PullRef): Promise<FixRow | null>;
}

export function createAdoption(ctx: ModuleContext, store: FixStore): Adoption {
  async function projectHasRepo(orgId: Id, projectId: Id, repoId: Id | null, repo: string): Promise<boolean> {
    const wanted = repo.toLowerCase();
    const repos = (await ctx.identity.listProjectRepos(projectId)).filter((r) => !repoId || r.id === repoId);
    if (repos.some((r) => r.githubRepo?.toLowerCase() === wanted)) return true;
    if (repoId) return false;
    const access = await ctx.services.optional('github')?.access(orgId, projectId);
    return access?.repo?.toLowerCase() === wanted;
  }

  async function committedDuring(orgId: Id, pull: PullRef, work: AgentWorkAtCommit, run: AgentRun): Promise<boolean> {
    if (work.committedBy === 'hive5') return true;
    const date = await ctx.services.optional('github')?.pulls.committedAt(orgId, { repo: pull.repo, sha: pull.headSha });
    const at = date ? Date.parse(date) : Number.NaN;
    const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
    return at >= Date.parse(run.startedAt) - COMMIT_TIME_MARGIN_MS && at <= end + COMMIT_TIME_MARGIN_MS;
  }

  async function agentPull(orgId: Id, pull: PullRef): Promise<AgentPull | null> {
    if (!pull.ownBranch || !(await store.anySwitch(orgId))) return null;
    const agents = ctx.services.optional('agents');
    const work = await agents?.workAtCommit(orgId, pull.headSha);
    const run = work ? await agents?.getRun(work.runId) : null;
    if (!work || !run || run.orgId !== orgId || run.context.prFixId) return null;
    const projectId = run.projectId ?? uuidOrNull(run.context.projectId);
    if (!projectId) return null;
    const payerId = resolveRunPayer(run).userId;
    const consent = await store.switchOf(projectId, payerId);
    if (!consent || !(await ctx.auth.getOrgRole(payerId, orgId))) return null;
    if (await store.knows(orgId, pull.subject, run.id)) return null;
    if (!(await projectHasRepo(orgId, projectId, uuidOrNull(run.context.repoId), pull.repo))) return null;
    if (!(await committedDuring(orgId, pull, work, run))) return null;
    return { run, projectId, payerId, consent };
  }

  return {
    async existingOrAdoptable(orgId, pull) {
      return (await store.current(orgId, pull.subject)) !== null || (await agentPull(orgId, pull)) !== null;
    },

    async adopt(orgId, pull) {
      const existing = await store.current(orgId, pull.subject);
      if (existing) return existing;
      const found = await agentPull(orgId, pull);
      if (!found) return null;
      const { run, projectId, payerId, consent } = found;
      return store.create({
        orgId,
        projectId,
        pull,
        originRunId: run.id,
        agentId: run.agentId,
        payerId,
        taskId: uuidOrNull(run.context.taskId),
        workflowRunId: uuidOrNull(run.context.workflowRunId),
        maxAttempts: consent.maxAttempts,
      });
    },
  };
}
