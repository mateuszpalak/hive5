import { defineMessages } from '@/shell';

/**
 * PLQ-561 (D57): the server's refusals of "Decide and report" on the agent start form. The form's
 * own strings are shared (`decideAndReportMessages` in `@/shell`, PLQ-600).
 */
export const startFlowMessages = defineMessages(
  'agents.startFlow',
  {
    refusedTitle: 'Decide and report is not allowed here',
    refusedBody: 'Only the person whose limit pays for the run, or an admin, may switch it on, and only in the app.',
    rejectedTitle: 'The server rejected the "Decide and report" settings',
    rejectedBody: 'Check the budget and the plan first answer, then try again.',
  },
  {
    refusedTitle: 'Tu nie można włączyć „Decyduj i raportuj”',
    refusedBody: 'Włączyć może tylko osoba, z której limitu płaci przebieg, albo administrator, i tylko w aplikacji.',
    rejectedTitle: 'Serwer odrzucił ustawienia „Decyduj i raportuj”',
    rejectedBody: 'Sprawdź budżet i odpowiedź o planie, potem spróbuj ponownie.',
  },
);
