import type { SERVER_MESSAGES_LIMITS_EN } from './server-messages.limits.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_LIMITS_PL: ServerTranslation<typeof SERVER_MESSAGES_LIMITS_EN> = {
  onlyPayerContinues: 'Tę pracę może wznowić tylko osoba, której limit za nią płaci. Możesz ją zatrzymać',
  flowBudgetPayerOrAdmin: 'O budżecie flow decyduje osoba, której limit płaci za flow, lub administrator',
  flowBudgetAppOnly: 'O zatrzymaniu na budżecie flow decyduje osoba w aplikacji Hive5; token API (skrypt, MCP, agent) nie może o nim zdecydować',
  flowBudgetAtMaximum: 'Ten limit jest już na maksimum: zakończ flow (albo przejrzyj decyzje agentów)',
  flowBudgetContinueOrEnd: 'Flow, który osiągnął budżet, można kontynuować albo zakończyć',
};
