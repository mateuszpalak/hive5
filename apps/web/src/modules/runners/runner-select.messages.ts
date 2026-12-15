import { defineMessages } from '@/shell';

export const runnerSelectMessages = defineMessages(
  'runnerSelect',
  {
    'runner.default': 'Default: your preferred device',
    'runner.help': 'Without a choice the run goes to your preferred device, else to any of your online devices. Set it in',
    'runner.server': 'Hive5 server',
    'runner.serverOff': 'Hive5 server (off: runs on your device instead)',
    'runner.where': 'Where the agent runs',
    'runner.unknownDevice': 'Unknown device',
    'runWhere.label': 'Where to run',
    'runWhere.any': "Any of the author's online devices",
    'runWhere.notAuthors': "A device that is not the author's",
    'runWhere.online': 'online',
    'runWhere.offline': 'offline',
    'runWhere.help': 'Automatic starts run here, sandboxed. Offline: they wait up to 24 hours.',
  },
  {
    'runner.default': 'Domyślnie: Twoje preferowane urządzenie',
    'runner.help': 'Bez wyboru przebieg trafia na Twoje preferowane urządzenie, a gdy jest offline, na dowolne Twoje urządzenie online. Ustawisz je w',
    'runner.server': 'Serwer Hive5',
    'runner.serverOff': 'Serwer Hive5 (wyłączony: zamiast niego Twoje urządzenie)',
    'runner.where': 'Gdzie działa agent',
    'runner.unknownDevice': 'Nieznane urządzenie',
    'runWhere.label': 'Gdzie uruchamiać',
    'runWhere.any': 'Dowolne urządzenie autora online',
    'runWhere.notAuthors': 'Urządzenie, które nie należy do autora',
    'runWhere.online': 'online',
    'runWhere.offline': 'offline',
    'runWhere.help': 'Starty automatyczne działają tutaj, w sandboxie. Offline: czekają do 24 godzin.',
  },
);
