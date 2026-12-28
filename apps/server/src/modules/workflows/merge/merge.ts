import type { Id, MergePullRequestBody, MergePullRequestResponse } from '@hive/contracts';
import { sm } from '@hive/contracts';
import { badRequest, conflict, HttpError, notFound } from '../../../sdk.ts';
import type { EngineCore } from '../engine/core.ts';
import { completeHumanTask } from '../engine/manual.ts';
import { linkRelatedRuns, type PullRequestRow } from '../results/recording.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { githubBlock, hive5Block, type Viewer } from './checks.ts';
import { insertMerge, refuseMerge } from './store.ts';
import { pullRequestsOfRun, readCandidate, recordMerged, settleEnded, viewPullRequest } from './view.ts';

export interface MergeRequest extends MergePullRequestBody {
  runId: Id;
  pullRequestId: Id;
  person: Viewer;
}

async function askGithub(core: EngineCore, run: RunRow, pr: PullRequestRow, input: MergeRequest): Promise<void> {
  const { db, services, audit } = core.ctx;
  const { person, headSha, method } = input;
  const attempt = await insertMerge(db, { orgId: run.orgId, runId: run.id, pullRequestId: pr.id, requestedBy: person.id, requestedName: person.name, headSha, method });
  const result = await services.get('github').merges.merge(run.orgId, { repo: pr.repo, number: pr.number, headSha, method });
  const after = await readCandidate(core, pr);
  if (result.status === 'merged') {
    const read = after.ok && after.candidate.state === 'merged' ? after.candidate : { mergedAt: null, mergedBy: after.ok ? after.candidate.tokenAccount : null };
    return recordMerged(core, pr, attempt, { mergedAt: read.mergedAt, mergedBy: read.mergedBy, mergeCommit: result.commit });
  }
  if (result.status === 'unknown') {
    if (!after.ok || after.candidate.state !== 'merged') throw conflict(sm('mergeNotConfirmed'));
    return settleEnded(core, pr, after.candidate);
  }
  const refusal = result.message ?? result.reason;
  await refuseMerge(db, attempt.id, refusal);
  await audit({
    orgId: run.orgId,
    actor: { kind: 'user', id: person.id },
    action: 'workflow.pull_request.merge_refused',
    target: run.id,
    data: { repo: pr.repo, number: pr.number, headSha, method, refusal },
  });
  if (result.reason === 'head_moved') throw conflict(sm('mergeHeadMoved'));
  if (result.reason === 'no_permission') throw conflict(sm('mergeTokenCannotWrite'));
  throw conflict(result.message ? sm('mergeRefusedByGithub', { reason: result.message }) : sm('mergeRefusedWithoutReason'));
}

async function mergeLocked(core: EngineCore, run: RunRow, pr: PullRequestRow, input: MergeRequest): Promise<void> {
  await linkRelatedRuns(core.ctx.db, pr.id);
  const block = await hive5Block(core, run, pr, input.person.role);
  if (block?.key === 'mergeAdminsOnly') throw new HttpError(403, 'forbidden', block);
  const read = await readCandidate(core, pr);
  if (!read.ok) throw conflict(read.block);
  const { candidate } = read;
  if (candidate.headSha !== input.headSha) throw conflict(sm('mergeHeadMoved'));
  if (candidate.state === 'merged') return settleEnded(core, pr, candidate);
  const refusal = block ?? githubBlock(candidate, pr.repo);
  if (refusal) throw conflict(refusal);
  if (!candidate.methods.includes(input.method)) throw badRequest(sm('mergeMethodNotAllowed'));
  await askGithub(core, run, pr, input);
}

async function completeStepAfterMerge(core: EngineCore, pr: PullRequestRow, input: MergeRequest): Promise<boolean> {
  const { runId, completeNodeId, person, headSha } = input;
  if (!completeNodeId) return false;
  try {
    await completeHumanTask(core, { runId, nodeId: completeNodeId, actingUserId: person.id, comment: `Merged ${pr.repo}#${pr.number} at ${headSha}` });
    return true;
  } catch (err) {
    if (!(err instanceof HttpError)) core.ctx.log.warn({ err, runId, nodeId: completeNodeId }, 'completing a step after a merge failed');
    const step = (await store.latestSteps(core.ctx.db, runId)).find((s) => s.nodeId === completeNodeId);
    return step?.nodeKind === 'human_task' && step.status === 'succeeded';
  }
}

export async function mergePullRequest(core: EngineCore, input: MergeRequest): Promise<MergePullRequestResponse> {
  const { runId, pullRequestId, person } = input;
  const loadRun = async (): Promise<RunRow> => {
    const run = await store.getRunRow(core.ctx.db, runId);
    if (!run) throw notFound(sm('runNotFound'));
    return run;
  };
  const pr = (await pullRequestsOfRun(core, await loadRun())).find((p) => p.id === pullRequestId);
  if (!pr) throw notFound(sm('mergePullRequestNotOfRun'));
  await core.track(core.locks.run(runId, () => core.locks.run(pullRequestId, async () => mergeLocked(core, await loadRun(), pr, input))));
  const stepCompleted = await completeStepAfterMerge(core, pr, input);
  const run = await loadRun();
  const current = (await pullRequestsOfRun(core, run)).find((p) => p.id === pullRequestId) ?? pr;
  return { pullRequest: await viewPullRequest(core, run, current, person.role), stepCompleted };
}
