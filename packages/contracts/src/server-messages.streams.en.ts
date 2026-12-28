import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_STREAMS_EN = {
  streamNotFound: 'Work stream not found',
  streamOnlyPayer: 'Only the person who created this work stream, and pays for it, can do this',
  streamOnlyPayerOrAdmin: 'Only the person who created this work stream or an admin can stop it',
  streamPlanChanged: 'The plan changed in the meantime; check it again before you approve',
  streamNotPossibleNow: 'This is not possible in the current state of the work stream; refresh the page',
  streamPlanInvalid: 'The plan cannot be used: {issues}',
  streamAgentNotAllowed: 'You cannot use this agent in the project',
  'notify.streamProposed': 'Plan to approve: {title}',
  'notify.streamProposedBody': 'Nothing starts before you approve the split.',
  'notify.streamPlanFailed': 'No usable plan: {title}',
  'notify.streamPlanFailedBody': 'Open the work stream to see why and ask again.',
  'notify.streamTaskFailed': 'A task stopped: {title}',
  'notify.streamTaskFailedBody': 'Only the tasks that depend on it wait. Open the work stream to decide.',
  'notify.streamBudget': 'Budget used up: {title}',
  'notify.streamBudgetBody': 'No new task starts until you raise the limits. Tasks that already run go on.',
  'notify.streamDone': 'Work stream finished: {title}',
  'notify.streamDoneBody': 'All its tasks are done.',
} as const satisfies ServerMessageCatalog;
