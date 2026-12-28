import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_LIMITS_EN = {
  onlyPayerContinues: 'Only the person whose limit pays can continue this work. You can stop it',
  stepNotWaitingForPayer: 'This step is not waiting for a limit, an account or a device',
  'payerBlocked.connect_account': 'No connected {provider} account for the step "{step}"',
  'payerBlocked.free_limit': 'Your {provider} limit ran out at the step "{step}"',
  'payerBlocked.add_device': 'You have no device to run the step "{step}"',
  'payerBlocked.check_devices': 'None of your devices could run the step "{step}"',
  'payerBlockedFix.connect_account': 'Connect the account and try again.',
  'payerBlockedFix.free_limit': 'Hand it off to someone with free limit, or try again after the limit renews.',
  'payerBlockedFix.add_device': 'Add a device (the desktop app or a VPS) and try again.',
  'payerBlockedFix.check_devices': 'Start the Hive5 app on a device or check its settings, and try again.',
  flowBudgetPayerOrAdmin: 'The flow budget is decided by the person whose limit pays for the flow, or an admin',
  flowBudgetAppOnly: 'A flow budget stop is decided by a person in the Hive5 app; an API token (script, MCP, agent) cannot decide it',
  flowBudgetAtMaximum: 'This limit is already at its maximum: end the flow (or review the agent decisions)',
  flowBudgetContinueOrEnd: 'A flow that reached its budget is continued or ended',
} as const satisfies ServerMessageCatalog;
