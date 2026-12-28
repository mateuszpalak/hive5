import type { Id } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { createAdoption } from './adopt.ts';
import type { NewFeedback, PullEvent, PullRef } from './feedback.ts';
import type { Inputs } from './inputs.ts';
import type { Outcomes } from './outcomes.ts';
import type { FixRow, FixStore } from './store.ts';

export function createIntake(ctx: ModuleContext, store: FixStore, { changed, checksPassed, pullClosed, stop, wait }: Outcomes, { mayAskForChanges }: Inputs) {
  const adoption = createAdoption(ctx, store);

  async function addFeedback(orgId: Id, pull: PullRef, feedback: NewFeedback): Promise<void> {
    if (!(await adoption.existingOrAdoptable(orgId, pull))) return;
    if (feedback.kind === 'review' && !(await mayCountAsReviewer(orgId, pull.repo, feedback.author))) return;
    const fix = await adoption.adopt(orgId, pull);
    if (!fix || fix.state === 'needs_person') return;
    if (!fix.heads.includes(pull.headSha)) {
      if (fix.state !== 'fixing') return void (await stop(fix, 'other_push'));
      await store.noteHead(fix.id, pull.headSha);
    }
    if (feedback.kind !== 'review' && pull.headSha !== fix.knownHead) return;
    if (!(await store.addFeedback(fix, feedback, pull.headSha))) return;
    if (fix.state === 'fixing') return changed(fix);
    await wait(fix);
  }

  async function mayCountAsReviewer(orgId: Id, repo: string, author: string | null): Promise<boolean> {
    return mayAskForChanges(orgId, repo, author).catch((err: unknown) => {
      ctx.log.warn({ err, repo }, 'pull request fix: the write access of a reviewer is checked again before the run');
      return true;
    });
  }

  async function handlesFeedback(orgId: Id, parsed: PullEvent): Promise<boolean> {
    if (parsed.kind === 'comment') {
      const fix = await store.current(orgId, parsed.pull.subject);
      return fix !== null && (fix.state === 'waiting' || fix.state === 'fixing' || fix.state === 'checking');
    }
    if (parsed.kind !== 'feedback' || !(await adoption.existingOrAdoptable(orgId, parsed.pull))) return false;
    return parsed.feedback.kind !== 'review' || mayCountAsReviewer(orgId, parsed.pull.repo, parsed.feedback.author);
  }

  async function headMoved(fix: FixRow, head: string): Promise<void> {
    if (fix.heads.includes(head)) return;
    if (fix.state === 'fixing') await store.noteHead(fix.id, head);
    else await stop(fix, 'other_push');
  }

  async function onPullEvent(orgId: Id, event: PullEvent): Promise<void> {
    if (event.kind === 'feedback') return addFeedback(orgId, event.pull, event.feedback);
    const fix = await store.current(orgId, event.pull.subject);
    if (!fix) return;
    switch (event.kind) {
      case 'closed':
        return void (await pullClosed(fix));
      case 'head':
        return headMoved(fix, event.pull.headSha);
      case 'checks_passed':
        if (event.pull.headSha === fix.knownHead && (fix.state === 'waiting' || fix.state === 'checking')) await checksPassed(fix);
        return;
      case 'comment':
        return;
    }
  }

  return { handlesFeedback, onPullEvent };
}
