import { defineMessages } from '@/shell';

export const runnerSelectMessages = defineMessages(
  'runnerSelect',
  {
    'runner.default': 'Default: your preferred device',
    'runner.help': 'Without a choice the run goes to your preferred device, else to any of your online devices. Set it in',
    'runner.serverGone': 'Hive5 server (removed: choose a device)',
    'runner.where': 'Where the agent runs',
    'runner.unknownDevice': 'Unknown device',
    'runWhere.label': 'Where to run',
    'runWhere.any': "Any of the author's online devices",
    'runWhere.notAuthors': "A device that is not the author's",
    'runWhere.online': 'online',
    'runWhere.offline': 'offline',
    'runWhere.help': 'Automatic starts run here, sandboxed. Offline: they wait up to 24 hours.',
    'runWhere.more': 'More',
    'runWhere.less': 'Less',
    'runWhere.details':
      'Automatic starts (schedule, webhook, event) run on this device of the author, only with a working sandbox and the network restriction. Offline: they wait up to 24 hours, then they are blocked and the author is told. Changing the author does not move the device.',
  },
  {
    'runner.default': 'Domyślnie: Twoje preferowane urządzenie',
    'runner.help': 'Bez wyboru przebieg trafia na Twoje preferowane urządzenie, a gdy jest offline, na dowolne Twoje urządzenie online. Ustawisz je w',
    'runner.serverGone': 'Serwer Hive5 (usunięty: wybierz urządzenie)',
    'runner.where': 'Gdzie działa agent',
    'runner.unknownDevice': 'Nieznane urządzenie',
    'runWhere.label': 'Gdzie uruchamiać',
    'runWhere.any': 'Dowolne urządzenie autora online',
    'runWhere.notAuthors': 'Urządzenie, które nie należy do autora',
    'runWhere.online': 'online',
    'runWhere.offline': 'offline',
    'runWhere.help': 'Starty automatyczne działają tutaj, w sandboxie. Offline: czekają do 24 godzin.',
    'runWhere.more': 'Więcej',
    'runWhere.less': 'Mniej',
    'runWhere.details':
      'Starty automatyczne (harmonogram, webhook, zdarzenie) działają na tym urządzeniu autora, tylko z działającym sandboxem i ograniczeniem sieci. Offline: czekają do 24 godzin, potem są zablokowane, a autor dostaje powiadomienie. Zmiana autora nie przenosi urządzenia.',
  },
);
