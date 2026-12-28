import type { CiChecksResult, EvidencePack, EvidenceProof, ResultVersionRef } from '@hive/contracts';
import { isHttpUrl } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { ciTargetOfTask, resolveCiTarget, type CiStatusCache } from '../gates.ts';
import * as store from '../store.ts';
import type { CiTarget, RunRow, StepRow } from '../types.ts';

export type CiProof = Extract<EvidenceProof, { kind: 'ci' }>;

export interface EvidenceCi {
  summary: EvidencePack['ci'];
  proof(check: string): CiProof;
}

async function pullRequestNamedByAgent(ctx: ModuleContext, run: RunRow, steps: readonly StepRow[]): Promise<CiTarget | null> {
  if (!run.projectId) return null;
  const repos = new Set((await ctx.identity.listProjectRepos(run.projectId)).flatMap((r) => (r.githubRepo ? [r.githubRepo.toLowerCase()] : [])));
  const newestFirst = steps.filter((s) => s.status === 'succeeded').sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
  for (const step of newestFirst) {
    const url = step.output?.['prUrl'];
    const target = typeof url === 'string' ? ciTargetOfTask({ source: { kind: 'github', externalId: url, url } }) : null;
    if (target?.repo && repos.has(target.repo.toLowerCase())) return target;
  }
  return null;
}

async function ciTarget(ctx: ModuleContext, db: Queryable, run: RunRow, steps: readonly StepRow[]): Promise<CiTarget | null> {
  const ofGate = (await store.listApprovals(db, run.id)).findLast((a) => a.ciTarget)?.ciTarget;
  return ofGate ?? resolveCiTarget({}, run.context) ?? (await pullRequestNamedByAgent(ctx, run, steps));
}

function unread(state: 'not_used' | 'no_target'): EvidenceCi {
  return { summary: { state, error: null }, proof: (check) => ({ kind: 'ci', check, state: 'unknown', url: null, sameVersion: false }) };
}

export function evidenceCiOf(result: CiChecksResult, version: Pick<ResultVersionRef, 'treeSha'> | null): EvidenceCi {
  const sameVersion = version !== null && !!result.treeSha && result.treeSha === version.treeSha;
  const state = !result.configured ? 'not_connected' : result.error ? 'error' : 'read';
  return {
    summary: { state, error: result.error ?? null },
    proof(check) {
      const found = result.checks.find((c) => c.name.toLowerCase() === check.toLowerCase());
      return { kind: 'ci', check: found?.name ?? check, state: found?.state ?? 'unknown', url: found?.url && isHttpUrl(found.url) ? found.url : null, sameVersion: sameVersion && found !== undefined };
    },
  };
}

export async function readEvidenceCi(
  ctx: ModuleContext,
  cache: CiStatusCache,
  input: { db: Queryable; run: RunRow; steps: readonly StepRow[]; version: ResultVersionRef | null; used: boolean },
): Promise<EvidenceCi> {
  if (!input.used) return unread('not_used');
  const target = await ciTarget(ctx, input.db, input.run, input.steps);
  if (!target) return unread('no_target');
  return evidenceCiOf(await cache.get(input.run.orgId, input.run.projectId, target, { withTree: true }), input.version);
}
