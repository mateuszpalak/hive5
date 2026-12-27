import type { SERVER_MESSAGES_HANDOFFS_EN } from './server-messages.handoffs.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_HANDOFFS_PL: ServerTranslation<typeof SERVER_MESSAGES_HANDOFFS_EN> = {
  noWorkflowStepHandOff: 'Brak kroku workflow do przekazania',
  onlyAgentStepHandedOff: 'Przekazać można tylko krok agenta',
  onlyStarterOrAdminHandsOff: 'Krok może przekazać tylko osoba, która uruchomiła workflow, lub administrator',
  stepNotWaitingForHandoff: 'Ten krok nie czeka na inną osobę: przekazać można tylko krok, który się nie powiódł albo nie ma limitu, konta lub urządzenia',
};
