import type { SERVER_MESSAGES_AUTOMATIONS_EN } from './server-messages.automations.en.ts';
import type { ServerTranslation } from './server-messages.ts';

export const SERVER_MESSAGES_AUTOMATIONS_PL: ServerTranslation<typeof SERVER_MESSAGES_AUTOMATIONS_EN> = {
  onlyAdminSetAnotherOwner: 'Tylko administrator może ustawić innego właściciela',
  'notify.automationNoRunner': 'Automatyzacja "{name}" nie ruszyła na Twoim urządzeniu',
  onlyOwnerTurnsOnAutomation: 'Włączyć tę automatyzację może tylko osoba, w której imieniu działa',
  onlyOwnerRunsOffAutomation: 'Ta automatyzacja jest wyłączona. Uruchomić ją może tylko osoba, w której imieniu działa',
  automationWorkflowOfAnotherAuthor:
    'Automatyzacja może sama uruchamiać tylko workflow osoby, w której imieniu działa, bo za przebieg płaci autor workflow. Wybierz taki workflow albo ustaw jego autora jako właściciela automatyzacji',
  'notify.automationNeedsOwner': 'Automatyzacja "{name}" czeka, aż ją włączysz',
  'notify.automationNeedsOwnerBody': '{person}: ta osoba ustawiła lub zmieniła automatyzację działającą w Twoim imieniu. Pozostanie wyłączona, dopóki jej nie sprawdzisz i nie włączysz.',
};
