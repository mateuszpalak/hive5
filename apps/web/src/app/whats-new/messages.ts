import { defineMessages } from '@/lib/i18n';

/** D77: strings of the "What's new" dialog, the /whats-new page and its entry points. */
export const whatsNewMessages = defineMessages(
  'whatsNew',
  {
    title: "What's new",
    'page.description': 'What changed in each version of Hive5',
    version: 'Version {version}',
    versionDate: 'Version {version}, {date}',
    current: 'Your version',
    seeAll: 'See all changes',
    earlier: {
      one: 'An earlier update',
      other: '{count} earlier updates',
    },
    gotIt: 'Got it',
    allUpdates: 'All updates',
    open: 'Open',
    empty: 'Release notes for this version are not written yet.',
    'support.title': "What's new",
    'support.description': 'What changed in your version and the ones before it.',
    'palette.hint': 'Hive5 {version}',
  },
  {
    title: 'Nowości',
    'page.description': 'Co się zmieniło w każdej wersji Hive5',
    version: 'Wersja {version}',
    versionDate: 'Wersja {version}, {date}',
    current: 'Twoja wersja',
    seeAll: 'Zobacz wszystkie zmiany',
    earlier: {
      one: 'Wcześniejsza aktualizacja',
      few: '{count} wcześniejsze aktualizacje',
      many: '{count} wcześniejszych aktualizacji',
      other: '{count} wcześniejszej aktualizacji',
    },
    gotIt: 'Rozumiem',
    allUpdates: 'Wszystkie aktualizacje',
    open: 'Otwórz',
    empty: 'Opis zmian w tej wersji jeszcze nie powstał.',
    'support.title': 'Nowości',
    'support.description': 'Co się zmieniło w Twojej wersji i w poprzednich.',
    'palette.hint': 'Hive5 {version}',
  },
);
