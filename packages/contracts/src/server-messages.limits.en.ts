import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_LIMITS_EN = {
  onlyPayerContinues: 'Only the person whose limit pays can continue this work. You can stop it',
  flowBudgetPayerOrAdmin: 'The flow budget is decided by the person whose limit pays for the flow, or an admin',
  flowBudgetAppOnly: 'A flow budget stop is decided by a person in the Hive5 app; an API token (script, MCP, agent) cannot decide it',
  flowBudgetAtMaximum: 'This limit is already at its maximum: end the flow (or review the agent decisions)',
  flowBudgetContinueOrEnd: 'A flow that reached its budget is continued or ended',
} as const satisfies ServerMessageCatalog;
