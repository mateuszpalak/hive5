import type { SERVER_MESSAGES_LIMITS_EN } from './server-messages.limits.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_LIMITS_PL: ServerTranslation<typeof SERVER_MESSAGES_LIMITS_EN> = {
  onlyPayerContinues: 'Tę pracę może wznowić tylko osoba, której limit za nią płaci. Możesz ją zatrzymać',
  stepNotWaitingForPayer: 'Ten krok nie czeka na limit, konto ani urządzenie',
  'payerBlocked.connect_account': 'Brak połączonego konta {provider} dla kroku „{step}”',
  'payerBlocked.free_limit': 'Twój limit {provider} skończył się na kroku „{step}”',
  'payerBlocked.add_device': 'Nie masz urządzenia, na którym ruszy krok „{step}”',
  'payerBlocked.check_devices': 'Żadne z Twoich urządzeń nie mogło uruchomić kroku „{step}”',
  'payerBlockedFix.connect_account': 'Połącz konto i spróbuj ponownie.',
  'payerBlockedFix.free_limit': 'Zleć go komuś z wolnym limitem albo spróbuj ponownie po odnowieniu limitu.',
  'payerBlockedFix.add_device': 'Dodaj urządzenie (aplikację desktop albo VPS) i spróbuj ponownie.',
  'payerBlockedFix.check_devices': 'Uruchom aplikację Hive5 na urządzeniu albo sprawdź jego ustawienia i spróbuj ponownie.',
  flowBudgetPayerOrAdmin: 'O budżecie flow decyduje osoba, której limit płaci za flow, lub administrator',
  flowBudgetAppOnly: 'O zatrzymaniu na budżecie flow decyduje osoba w aplikacji Hive5; token API (skrypt, MCP, agent) nie może o nim zdecydować',
  flowBudgetAtMaximum: 'Ten limit jest już na maksimum: zakończ flow (albo przejrzyj decyzje agentów)',
  flowBudgetContinueOrEnd: 'Flow, który osiągnął budżet, można kontynuować albo zakończyć',
};
