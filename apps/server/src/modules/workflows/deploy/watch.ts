import type { DeployCheckReason, DeployCheckState, DeployFigures, SentryFailure, SentryRead } from '@hive/contracts';
import { isModuleOn, type ModuleContext } from '../../../sdk.ts';
import { afterFailure, isPastGivingUp, isPastLooking, isWatchOver, MAX_FAILURES, nextLookForDeploy, nextWatch, periodsOf } from './schedule.ts';
import * as store from './store.ts';
import type { CheckRow } from './store.ts';
import { deployVerdict } from './verdict.ts';

const CHECK_BATCH = 5;
const MAX_RATE_LIMITED = 20;

type FailedRead = { reason: SentryFailure | 'github_failed'; retryAt: string | null };

export class DeployWatcher {
  readonly #ctx: ModuleContext;
  #timer: ReturnType<typeof setInterval> | null = null;
  #sweeping: Promise<void> | null = null;

  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  start(intervalMs: number): void {
    if (this.#timer || intervalMs <= 0) return;
    this.#timer = setInterval(() => void this.sweep(), intervalMs);
    this.#timer.unref?.();
  }

  async close(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#sweeping;
  }

  sweep(): Promise<void> {
    this.#sweeping ??= this.#checkDue()
      .catch((err: unknown) => this.#ctx.log.warn({ err }, 'checking deploys failed'))
      .finally(() => {
        this.#sweeping = null;
      });
    return this.#sweeping;
  }

  async #checkDue(): Promise<void> {
    await store.adoptMerged(this.#ctx.db);
    for (let checked = 0; checked < CHECK_BATCH; checked++) {
      const check = await store.claimDue(this.#ctx.db);
      if (!check) return;
      try {
        await this.#check(check);
      } catch (err) {
        this.#ctx.log.warn({ err, checkId: check.id }, 'checking a deploy failed');
        await this.#retryOrGiveUp(check, { reason: 'failed', retryAt: null });
      }
    }
  }

  async #check(check: CheckRow): Promise<void> {
    const settings = await store.settingsOf(this.#ctx.db, check.projectId);
    if (!settings?.enabledAt || !(await isModuleOn(this.#ctx, check.orgId, 'workflows'))) return this.#end(check, 'unchecked', 'off');
    return check.state === 'watching' ? this.#watch(check) : this.#lookForDeploy(check);
  }

  async #lookForDeploy(check: CheckRow): Promise<void> {
    const { db, services } = this.#ctx;
    const sentry = services.optional('sentry');
    if (!sentry || !(await sentry.isConnected(check.orgId))) return this.#end(check, 'unchecked', 'sentry_not_connected');
    const project = check.sentryProject ?? (await sentry.projectOf(check.orgId, { projectId: check.projectId, repo: check.repo }));
    if (!project) return this.#end(check, 'unchecked', 'no_sentry_project');
    const commit = check.mergeCommit ?? (await this.#mergeCommit(check));
    if (commit instanceof Error) return this.#retryOrGiveUp(check, { reason: 'github_failed', retryAt: null });
    if (!commit) return this.#end(check, 'unchecked', 'no_commit');
    await store.saveSource(db, check.id, { sentryProject: project, mergeCommit: commit });

    const now = Date.now();
    const last = isPastLooking(check.mergedAt, now);
    const read = await sentry.deployOf(check.orgId, { project, environment: check.environment, commit, mergedAt: check.mergedAt, thorough: last });
    if (!read.ok) return this.#retryOrGiveUp(check, read);
    if (read.value.found) {
      await store.startWatching(db, check.id, read.value.deploy);
      return this.#changed(check);
    }
    if (last) return this.#end(check, 'unchecked', read.value.missing);
    await store.checkAgain(db, check.id, { at: nextLookForDeploy(check.mergedAt, now), failures: 0 });
  }

  async #mergeCommit({ orgId, repo, number }: CheckRow): Promise<string | null | Error> {
    try {
      return (await this.#ctx.services.optional('github')?.pullRequest(orgId, { repo, number }))?.mergeCommit ?? null;
    } catch (err) {
      return err instanceof Error ? err : new Error('GitHub could not be read');
    }
  }

  async #watch(check: CheckRow): Promise<void> {
    const { sentryProject, releaseVersion, deployedAt, orgId, environment } = check;
    const sentry = this.#ctx.services.optional('sentry');
    if (!sentry || !sentryProject || !releaseVersion || !deployedAt) return this.#end(check, 'unchecked', 'sentry_not_connected');
    const { before, after } = periodsOf(deployedAt, check.watchHours);
    const now = Date.now();
    const over = isWatchOver(after.to, now);
    const soFar = { from: after.from, to: over ? after.to : new Date(Math.min(now, Date.parse(after.to))).toISOString() };
    const read: SentryRead<DeployFigures> = await sentry.releaseHealth(orgId, { project: sentryProject, environment, version: releaseVersion, before, after: soFar });
    if (!read.ok) return this.#retryOrGiveUp(check, read);
    const figures = read.value;
    const verdict = deployVerdict(figures);
    if (over || verdict.state === 'regression' || verdict.reason === 'another_release') return this.#end(check, verdict.state, verdict.reason, figures);
    await store.checkAgain(this.#ctx.db, check.id, { at: nextWatch(after, now), failures: 0, figures });
    await this.#changed(check);
  }

  async #retryOrGiveUp(check: CheckRow, { reason, retryAt }: FailedRead): Promise<void> {
    if (reason === 'not_connected') return this.#end(check, 'unchecked', 'sentry_not_connected');
    if (reason === 'no_permission') return this.#end(check, 'unchecked', 'no_permission');
    const now = Date.now();
    const watching = check.state === 'watching';
    const outOfTime = watching ? isPastGivingUp(periodsOf(check.deployedAt!, check.watchHours).after.to, now) : isPastLooking(check.mergedAt, now) && check.failures > 0;
    const failures = check.failures + 1;
    if (outOfTime || failures > (reason === 'rate_limited' ? MAX_RATE_LIMITED : MAX_FAILURES)) {
      if (watching) return this.#end(check, 'uncertain', 'sentry_failed');
      return this.#end(check, 'unchecked', reason === 'github_failed' ? 'github_failed' : 'sentry_failed');
    }
    await store.checkAgain(this.#ctx.db, check.id, { at: retryAt ?? afterFailure(check.failures, now), failures });
    if (reason === 'rate_limited') await store.postponeOrg(this.#ctx.db, check.orgId, retryAt ?? afterFailure(0, now));
  }

  async #end(check: CheckRow, state: DeployCheckState, reason: DeployCheckReason | null, figures?: DeployFigures): Promise<void> {
    if (await store.finish(this.#ctx.db, check.id, { state, reason, ...(figures ? { figures } : {}) })) await this.#changed(check);
  }

  #changed(check: CheckRow): Promise<void> {
    return announceDeployCheck(this.#ctx, check);
  }
}

export async function announceDeployCheck(ctx: ModuleContext, check: Pick<CheckRow, 'id' | 'orgId'>): Promise<void> {
  await ctx.bus.emit('workflow.deploy_check.changed', { checkId: check.id }, { audience: { org: check.orgId } });
}
