import type { AgentApproval, Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { RunAccess } from './access.ts';
import { lessonNotifier } from './learning.ts';
import { saveRejectionLesson, type LessonScope } from './lessons.ts';
import * as repo from './repo.ts';

export async function lessonFromRefusal(
  ctx: ModuleContext,
  access: Pick<RunAccess, 'isDirect'>,
  input: { approval: AgentApproval; rejecterId: Id; readsContent: boolean },
): Promise<LessonScope | null> {
  const { approval, rejecterId, readsContent } = input;
  try {
    const agent = await repo.getAgent(ctx.db, approval.agentId);
    if (!agent) return null;
    const run = await repo.getRun(ctx.db, approval.runId);
    return await saveRejectionLesson(ctx.services.optional('knowledge'), {
      approval,
      agent,
      rejecterId,
      reason: approval.comment ?? '',
      privateRun: !readsContent || !run || (await access.isDirect(run)),
      notifyOwner: lessonNotifier(ctx, agent, rejecterId),
    });
  } catch (err) {
    ctx.log.warn({ err, approvalId: approval.id }, 'saving the rejection lesson failed');
    return null;
  }
}
