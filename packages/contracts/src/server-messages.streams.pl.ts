import type { SERVER_MESSAGES_STREAMS_EN } from './server-messages.streams.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_STREAMS_PL: ServerTranslation<typeof SERVER_MESSAGES_STREAMS_EN> = {
  streamNotFound: 'Nie znaleziono strumienia pracy',
  streamOnlyPayer: 'Może to zrobić tylko osoba, która utworzyła ten strumień pracy i za niego płaci',
  streamOnlyPayerOrAdmin: 'Zatrzymać ten strumień pracy może tylko osoba, która go utworzyła, albo admin',
  streamPlanChanged: 'Plan zmienił się w międzyczasie; sprawdź go jeszcze raz przed zatwierdzeniem',
  streamNotPossibleNow: 'W obecnym stanie strumienia pracy to niemożliwe; odśwież stronę',
  streamPlanInvalid: 'Nie można użyć tego planu: {issues}',
  streamAgentNotAllowed: 'Nie możesz użyć tego agenta w projekcie',
  'notify.streamProposed': 'Plan do zatwierdzenia: {title}',
  'notify.streamProposedBody': 'Nic nie ruszy, dopóki nie zatwierdzisz podziału.',
  'notify.streamPlanFailed': 'Brak planu do użycia: {title}',
  'notify.streamPlanFailedBody': 'Otwórz strumień pracy, zobacz dlaczego i poproś jeszcze raz.',
  'notify.streamTaskFailed': 'Zadanie się zatrzymało: {title}',
  'notify.streamTaskFailedBody': 'Czekają tylko zadania, które od niego zależą. Otwórz strumień pracy i zdecyduj.',
  'notify.streamBudget': 'Budżet wykorzystany: {title}',
  'notify.streamBudgetBody': 'Żadne nowe zadanie nie ruszy, dopóki nie podniesiesz limitów. Rozpoczęte zadania działają dalej.',
  'notify.streamDone': 'Strumień pracy zakończony: {title}',
  'notify.streamDoneBody': 'Wszystkie zadania są gotowe.',
};
