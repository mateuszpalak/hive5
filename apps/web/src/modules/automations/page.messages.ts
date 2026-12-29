import { defineMessages } from '@/shell';

export const automationPageMessages = defineMessages(
  'automations.page',
  {
    more: 'More actions',
    payer: '{name} · uses {name}’s limit',
    'authority.webhook': 'A webhook start never gets the owner’s authority: agents run with the least permissions, and gates wait for a person.',
    'authority.poll': 'A start from polling never gets the owner’s authority: agents run with the least permissions, and gates wait for a person.',
    'authority.event': 'A start from a Hive5 event never gets the owner’s authority: agents run with the least permissions, and gates wait for a person.',
    lastRun: 'Last run: {status}',
    notRunYet: 'Not run yet',
    cancel: 'Cancel',
    filterFormat: 'Filter format',
    ownerTurnsOn: 'Only this person can turn the automation on. When you save a change for them, it is off until they do.',
  },
  {
    more: 'Więcej działań',
    payer: '{name} · korzysta z limitu tej osoby',
    'authority.webhook': 'Start z webhooka nigdy nie dostaje uprawnień właściciela: agenty działają z najmniejszymi uprawnieniami, a bramki czekają na człowieka.',
    'authority.poll': 'Start z odpytywania nigdy nie dostaje uprawnień właściciela: agenty działają z najmniejszymi uprawnieniami, a bramki czekają na człowieka.',
    'authority.event': 'Start ze zdarzenia w Hive5 nigdy nie dostaje uprawnień właściciela: agenty działają z najmniejszymi uprawnieniami, a bramki czekają na człowieka.',
    lastRun: 'Ostatnie uruchomienie: {status}',
    notRunYet: 'Jeszcze nie uruchomiono',
    cancel: 'Anuluj',
    filterFormat: 'Format filtra',
    ownerTurnsOn: 'Włączyć automatyzację może tylko ta osoba. Gdy zapiszesz za nią zmianę, automatyzacja będzie wyłączona, dopóki sama jej nie włączy.',
  },
);
