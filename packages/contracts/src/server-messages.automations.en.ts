import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_AUTOMATIONS_EN = {
  onlyAdminSetAnotherOwner: 'Only an admin can set another owner',
  'notify.automationNoRunner': 'Automation "{name}" did not start on your device',
  onlyOwnerTurnsOnAutomation: 'Only the person this automation runs on behalf of can turn it on',
  onlyOwnerRunsOffAutomation: 'This automation is off. Only the person it runs on behalf of can run it',
  automationWorkflowOfAnotherAuthor:
    'An automation can start on its own only a workflow of the person it runs on behalf of, because the workflow author pays. Choose such a workflow or let its author own the automation',
  'notify.automationNeedsOwner': 'Automation "{name}" waits for you to turn it on',
  'notify.automationNeedsOwnerBody': '{person} set it up or changed it to run on your behalf. It stays off until you check it and turn it on.',
} as const satisfies ServerMessageCatalog;
