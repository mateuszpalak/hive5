import { READINESS_CHECKS, type ProjectRepo, type ReadinessCheck, type ReadinessItem, type ReadinessReason, type ReadinessReport, type RepoEnvironmentTrial } from '@hive/contracts';
import { checkFiles, type FileCheck, type Finding } from './file-checks.ts';
import { githubFailure, openRepo, type OpenedRepo, type RepoFilesContext } from './repo-files.ts';

const unknown = (reason: ReadinessReason<'unknown'>): Finding => ({ state: 'unknown', reason });

const FAILED_STEP = { setup: 'failed_setup', start: 'failed_start', health: 'failed_health' } as const;

function commandsCheck({ configured, outcome }: RepoEnvironmentTrial): Finding & { at?: string } {
  if (!configured) return { state: 'problem', reason: 'not_set' };
  if (!outcome) return unknown('not_used');
  if (outcome.state === 'ready') return { state: 'ok', reason: 'worked', at: outcome.at };
  return { state: 'problem', reason: FAILED_STEP[outcome.step ?? 'start'], at: outcome.at };
}

function protectionCheck(github: OpenedRepo['github']): Finding {
  if (!github) return unknown('not_on_github');
  if (!github.ok) return unknown(githubFailure(github.reason));
  if (github.value.protected === null) return unknown('github_no_access');
  return github.value.protected ? { state: 'ok', reason: 'protected' } : { state: 'problem', reason: 'unprotected' };
}

async function externalCi(ctx: RepoFilesContext, repo: ProjectRepo, github: OpenedRepo['github']): Promise<Finding> {
  if (!github?.ok) return unknown('ci_not_visible');
  const seen = await ctx.services.optional('github')?.ciChecks(repo.orgId, { repoId: repo.id, ref: github.value.commit });
  if (!seen?.configured || seen.error) return unknown('ci_not_visible');
  return seen.checks.length > 0 ? { state: 'ok', reason: 'checks_seen' } : { state: 'problem', reason: 'not_found' };
}

async function fileFindings(ctx: RepoFilesContext, repo: ProjectRepo, { files, github }: OpenedRepo): Promise<Record<FileCheck, Finding>> {
  if (typeof files === 'string') {
    const none = unknown(files);
    return { instructions: none, tests: none, lint: none, types: none, ci: none };
  }
  const findings = await checkFiles(files);
  return findings.ci.state === 'problem' ? { ...findings, ci: await externalCi(ctx, repo, github) } : findings;
}

function toItem(check: ReadinessCheck, { evidence, at, ...finding }: Finding & { at?: string }): ReadinessItem {
  return { check, ...finding, evidence: evidence ?? null, at: at ?? null };
}

export async function checkRepo(ctx: RepoFilesContext, repo: ProjectRepo): Promise<Pick<ReadinessReport, 'branch' | 'commit' | 'items'>> {
  const [opened, trial] = await Promise.all([openRepo(ctx, repo), ctx.services.optional('runners')?.environmentTrial(repo.orgId, repo.id)]);
  const findings: Record<ReadinessCheck, Finding & { at?: string }> = {
    ...(await fileFindings(ctx, repo, opened)),
    commands: trial ? commandsCheck(trial) : unknown('not_used'),
    branch_protection: protectionCheck(opened.github),
  };
  return { branch: opened.branch, commit: opened.commit, items: READINESS_CHECKS.map((check) => toItem(check, findings[check])) };
}
