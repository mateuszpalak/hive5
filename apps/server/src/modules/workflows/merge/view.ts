import type { GithubMergeCandidate, Id, OrgRole, PullRequestDetails, RunPullRequest, ServerMessage } from '@hive/contracts';
import { sm } from '@hive/contracts';
import type { EngineCore } from '../engine/core.ts';
import { TERMINAL } from '../engine/core.ts';
import { findPullRequest, linkRelatedRuns, linkRuns, settlePullRequest, upsertPullRequest, type PullRequestRow } from '../results/recording.ts';
import { SHARED_BRANCHES } from '../results/tracker.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { changedAfterGate, githubBlock, hive5Block } from './checks.ts';
import { confirmedMerge, confirmMerge, dropUnansweredMerges, pullRequestsMadeByRun, unansweredMerge, type MergeRow } from './store.ts';

async function findOnBranches(core: EngineCore, run: RunRow): Promise<void> {
  const { db, services } = core.ctx;
  const github = services.optional('github');
  const agents = services.optional('agents');
  if (!github || !agents) return;
  for (const { githubRepo: repo, branch } of await agents.usage.workflowRunBranches({ orgId: run.orgId, workflowRunId: run.id })) {
    if (SHARED_BRANCHES.has(branch)) continue;
    for (const { number, url } of await github.merges.openOnBranch(run.orgId, { repo, branch })) {
      const pr = (await findPullRequest(db, { orgId: run.orgId, repo, number })) ?? (await upsertPullRequest(db, { orgId: run.orgId, repo, number, url }));
      await linkRuns(db, pr.id, [run.id], 'branch');
    }
  }
}

export async function pullRequestsOfRun(core: EngineCore, run: RunRow): Promise<PullRequestRow[]> {
  const known = await pullRequestsMadeByRun(core.ctx.db, run.id);
  if (known.length) return known;
  await findOnBranches(core, run).catch((err: unknown) => core.ctx.log.debug({ err, runId: run.id }, 'looking for pull requests of a run failed'));
  return pullRequestsMadeByRun(core.ctx.db, run.id);
}

export async function recordMerged(core: EngineCore, pr: PullRequestRow, attempt: MergeRow, candidate: Pick<GithubMergeCandidate, 'mergedAt' | 'mergedBy' | 'mergeCommit'>): Promise<void> {
  const at = candidate.mergedAt ?? new Date().toISOString();
  const row = await core.ctx.db.begin(async (tx) => {
    const confirmed = await confirmMerge(tx, attempt.id, { mergeCommit: candidate.mergeCommit, githubAccount: candidate.mergedBy, at });
    if (!confirmed) return null;
    await settlePullRequest(tx, pr.id, { state: 'merged', at });
    await dropUnansweredMerges(tx, pr.id);
    return confirmed;
  });
  if (!row) return;
  await core.ctx.audit({
    orgId: row.orgId,
    actor: row.requestedBy ? { kind: 'user', id: row.requestedBy } : { kind: 'system' },
    action: 'workflow.pull_request.merged',
    target: row.runId,
    data: { repo: pr.repo, number: pr.number, headSha: row.headSha, method: row.method, mergeCommit: row.mergeCommit, githubAccount: row.githubAccount },
  });
  await core.ctx.bus.emit('workflow.pull_request.changed', { runId: row.runId }, { audience: { topic: `workflow.run:${row.runId}` } });
}

function mergedWithOurToken({ mergedBy, tokenAccount }: GithubMergeCandidate): boolean {
  return tokenAccount ? mergedBy === tokenAccount : (mergedBy?.endsWith('[bot]') ?? false);
}

export async function settleEnded(core: EngineCore, pr: PullRequestRow, candidate: GithubMergeCandidate): Promise<void> {
  if (candidate.state !== 'merged') return;
  const attempt = mergedWithOurToken(candidate) ? await unansweredMerge(core.ctx.db, pr.id, candidate.headSha) : null;
  if (attempt) return recordMerged(core, pr, attempt, candidate);
  await settlePullRequest(core.ctx.db, pr.id, { state: 'merged', at: candidate.mergedAt ?? new Date().toISOString() });
  await dropUnansweredMerges(core.ctx.db, pr.id);
}

export type CandidateRead = { ok: true; candidate: GithubMergeCandidate } | { ok: false; block: ServerMessage };

export async function readCandidate(core: EngineCore, pr: PullRequestRow): Promise<CandidateRead> {
  const { services, log } = core.ctx;
  try {
    const candidate = await services.optional('github')?.merges.candidate(pr.orgId, { repo: pr.repo, number: pr.number });
    return candidate ? { ok: true, candidate } : { ok: false, block: sm('mergeGithubNotConnected') };
  } catch (err) {
    log.debug({ err, repo: pr.repo, number: pr.number }, 'reading a pull request to merge failed');
    return { ok: false, block: err instanceof Error && err.name === 'GithubNotConnected' ? sm('mergeGithubNotConnected') : sm('mergeGithubNotReadable') };
  }
}

async function detailsOf(core: EngineCore, run: RunRow, pr: PullRequestRow, candidate: GithubMergeCandidate): Promise<PullRequestDetails> {
  const github = core.ctx.services.get('github');
  const [ci, changed] = await Promise.all([
    github.ciChecks(run.orgId, { repo: pr.repo, ref: candidate.headSha }).catch(() => null),
    changedAfterGate(core, run, pr.repo, candidate.headSha).catch(() => false),
  ]);
  return {
    title: candidate.title,
    headSha: candidate.headSha,
    headRef: candidate.headRef,
    baseRef: candidate.baseRef,
    checks: ci && ci.configured && !ci.error ? ci.checks : null,
    reviews: candidate.reviews,
    methods: candidate.methods,
    githubAccount: candidate.tokenAccount,
    changedAfterGate: changed,
  };
}

async function openHumanTask(core: EngineCore, run: RunRow): Promise<RunPullRequest['completes']> {
  if (TERMINAL.has(run.status)) return null;
  const open = (await store.latestSteps(core.ctx.db, run.id)).filter((s) => s.nodeKind === 'human_task' && s.status === 'blocked');
  const [step] = open;
  if (!step || open.length > 1) return null;
  const graph = await core.graphFor(run.workflowId, run.workflowVersion);
  return { nodeId: step.nodeId, label: graph.nodes.find((n) => n.id === step.nodeId)?.label || step.nodeId };
}

async function endedView(core: EngineCore, run: RunRow, pr: PullRequestRow): Promise<RunPullRequest> {
  const own = await confirmedMerge(core.ctx.db, pr.id);
  return {
    ...baseView(run, pr),
    state: pr.state,
    details: null,
    block: null,
    merged:
      pr.state === 'merged'
        ? { at: own?.finishedAt ?? pr.endedAt, byName: own?.requestedName ?? null, headSha: own?.headSha ?? null, commit: own?.mergeCommit ?? null, githubAccount: own?.githubAccount ?? null }
        : null,
    completes: null,
  };
}

const baseView = (run: RunRow, pr: PullRequestRow) => ({ id: pr.id, runId: run.id, repo: pr.repo, number: pr.number, url: pr.url ?? `https://github.com/${pr.repo}/pull/${pr.number}` });

export async function viewPullRequest(core: EngineCore, run: RunRow, pr: PullRequestRow, role: OrgRole): Promise<RunPullRequest> {
  const { db } = core.ctx;
  if (pr.state === 'merged' && !(await unansweredMerge(db, pr.id))) return endedView(core, run, pr);
  await linkRelatedRuns(db, pr.id);
  const [read, ownBlock, completes] = await Promise.all([readCandidate(core, pr), hive5Block(core, run, pr, role), openHumanTask(core, run)]);
  if (!read.ok) return pr.state === 'merged' ? endedView(core, run, pr) : { ...baseView(run, pr), state: pr.state, details: null, block: read.block, merged: null, completes };
  const { candidate } = read;
  if (candidate.state === 'merged') {
    await settleEnded(core, pr, candidate);
    return endedView(core, run, { ...pr, state: 'merged', endedAt: candidate.mergedAt });
  }
  return {
    ...baseView(run, pr),
    url: candidate.url,
    state: candidate.state,
    details: await detailsOf(core, run, pr, candidate),
    block: ownBlock ?? githubBlock(candidate, pr.repo),
    merged: null,
    completes,
  };
}

export async function viewPullRequestsOfRun(core: EngineCore, run: RunRow, role: OrgRole, skip: ReadonlySet<Id> = new Set()): Promise<RunPullRequest[]> {
  const rows = (await pullRequestsOfRun(core, run)).filter((pr) => !skip.has(pr.id));
  return Promise.all(rows.map((pr) => viewPullRequest(core, run, pr, role)));
}
