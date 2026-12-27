import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_HANDOFFS_EN = {
  noWorkflowStepHandOff: 'No workflow step to hand off',
  onlyAgentStepHandedOff: 'Only an agent step can be handed off',
  onlyStarterOrAdminHandsOff: 'Only the person who started the run or an admin can hand off its step',
  stepNotWaitingForHandoff: 'This step does not wait for another person: only a step that failed or has no limit, account or device can be handed off',
} as const satisfies ServerMessageCatalog;
