import type { GithubMergeCandidate, Id, OrgRole } from '@hive/contracts';
import { roleAtLeast, sm, type ServerMessage } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { TERMINAL, type EngineCore } from '../engine/core.ts';
import type { PullRequestRow } from '../results/recording.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { gateInTheWay } from './gates-passed.ts';
import { hasNewerRunInFlow, otherRunsOnPullRequest } from './store.ts';

async function isProjectRepo(ctx: ModuleContext, run: RunRow, repo: string): Promise<boolean> {
  if (!run.projectId) return false;
  const [repos, access] = await Promise.all([ctx.identity.listProjectRepos(run.projectId), ctx.services.optional('github')?.access(run.orgId, run.projectId)]);
  return [...repos.map((r) => r.githubRepo), access?.repo].some((name) => name?.toLowerCase() === repo.toLowerCase());
}

async function gateOf(core: EngineCore, run: RunRow): Promise<ServerMessage | null> {
  const { db } = core.ctx;
  const [graph, latest, approvals] = await Promise.all([core.graphFor(run.workflowId, run.workflowVersion), store.latestSteps(db, run.id), store.listApprovals(db, run.id)]);
  return gateInTheWay(graph, latest, approvals);
}

async function otherRunGate(core: EngineCore, run: RunRow, pr: PullRequestRow): Promise<ServerMessage | null> {
  for (const other of await otherRunsOnPullRequest(core.ctx.db, pr.id, run.id)) {
    if (!TERMINAL.has(other.status) && (await gateOf(core, other))) return sm('mergeOtherRunGate');
  }
  return null;
}

export async function hive5Block(core: EngineCore, run: RunRow, pr: PullRequestRow, role: OrgRole): Promise<ServerMessage | null> {
  if (!roleAtLeast(role, 'admin')) return sm('mergeAdminsOnly');
  if (!(await isProjectRepo(core.ctx, run, pr.repo))) return sm('mergeRepoNotInProject', { repo: pr.repo });
  if (await hasNewerRunInFlow(core.ctx.db, run)) return sm('mergeNewerRun');
  return (await gateOf(core, run)) ?? otherRunGate(core, run, pr);
}

export function githubBlock(candidate: GithubMergeCandidate, repo: string): ServerMessage | null {
  const base = candidate.baseRef;
  if (candidate.state === 'closed') return sm('mergeAlreadyClosed');
  if (candidate.headRepo?.toLowerCase() !== repo.toLowerCase()) return sm('mergeFromFork');
  if (!candidate.tokenCanWrite) return sm('mergeTokenCannotWrite');
  switch (candidate.mergeState) {
    case 'draft':
      return sm('mergeDraft');
    case 'conflicts':
      return sm('mergeConflicts', { base });
    case 'behind':
      return sm('mergeBehind', { base });
    case 'blocked':
      return sm('mergeProtected', { base });
    case 'checking':
      return sm('mergeStillChecking');
    case 'ready':
      return null;
  }
}

export async function changedAfterGate(core: EngineCore, run: RunRow, repo: string, sha: string): Promise<boolean> {
  const approvedAt = (await store.listApprovals(core.ctx.db, run.id)).flatMap((a) => (a.status === 'approved' && a.decidedAt ? [Date.parse(a.decidedAt)] : []));
  if (!approvedAt.length) return false;
  const committedAt = await core.ctx.services.optional('github')?.pulls.committedAt(run.orgId, { repo, sha });
  return committedAt ? Date.parse(committedAt) > Math.max(...approvedAt) : false;
}

export type Viewer = { id: Id; name: string; role: OrgRole };
