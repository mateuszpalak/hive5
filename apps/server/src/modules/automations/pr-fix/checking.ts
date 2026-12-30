import type { ModuleContext } from '../../../sdk.ts';
import { checksFeedback, conflictFeedback } from './feedback.ts';
import type { Inputs } from './inputs.ts';
import { MAX_CHECKS_POLLS, type Outcomes } from './outcomes.ts';
import type { FixRow, FixStore } from './store.ts';

export const CHECKS_POLL_MS = 2 * 60_000;
const NO_CHECKS_AFTER_MS = 10 * 60_000;

export function createChecking(ctx: ModuleContext, store: FixStore, { checksPassed, needsPerson, stop, tryAgainLater, wait }: Outcomes, { usablePull }: Inputs) {
  async function lookAtChecks(fix: FixRow): Promise<void> {
    try {
      const pull = await usablePull(fix);
      if (!pull) return;
      if (!fix.heads.includes(pull.headSha)) return void (await stop(fix, 'other_push'));
      if (pull.conflicts && pull.headSha === fix.knownHead && (await store.addFeedback(fix, conflictFeedback(fix.knownHead, pull.baseRef), fix.knownHead))) return await wait(fix);
      const ci = await ctx.services.get('github').ciChecks(fix.orgId, { repo: fix.repo, ref: fix.knownHead });
      if (ci.error || !ci.configured) throw new Error(ci.error ?? 'GitHub is not connected');
      const failed = ci.checks.filter((c) => c.state === 'failure').map((c) => c.name);
      const pending = ci.checks.some((c) => c.state === 'pending') || (!ci.checks.length && Date.now() - Date.parse(fix.updatedAt) < NO_CHECKS_AFTER_MS);
      if (pending) {
        if ((await store.wakeIn(fix.id, CHECKS_POLL_MS, { counts: true })) > MAX_CHECKS_POLLS) await needsPerson(fix, 'checks_unfinished');
        return;
      }
      if (!failed.length) return await checksPassed(fix);
      if (!(await store.addFeedback(fix, checksFeedback(failed, `${fix.prUrl}/checks`), fix.knownHead))) {
        const rows = await store.feedback([fix.id]);
        await store.setFeedback(
          rows.filter((r) => r.key === 'checks').map((r) => r.id),
          { state: 'open' },
        );
      }
      await wait(fix);
    } catch (err) {
      await tryAgainLater(fix, err);
    }
  }

  return lookAtChecks;
}
