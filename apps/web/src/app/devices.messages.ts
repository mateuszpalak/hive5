import { defineMessages } from '@/lib/i18n';

/**
 * PLQ-577 (D60): the "waiting for a device" notice (a1) used by the run page, chat, workflow steps
 * and automations. The "Add a device" card and hint belong to the runners module (PLQ-635).
 */
export const deviceSetupMessages = defineMessages(
  'deviceSetup',
  {
    'wait.chipWaiting': 'Waiting for a device',
    'wait.chipBlocked': 'No device',
    'wait.left': 'It waits {left} more (until {time}), then it stops and you can hand it off.',
    'wait.leftNoHandoff': 'It waits {left} more (until {time}), then it stops.',
    'wait.leftShort': '{left} left',
    'wait.over': 'The wait is over; it stops in a moment.',
    'left.lessThanMinute': 'less than a minute',
    'left.minutes': { one: '{count} minute', other: '{count} minutes' },
    'left.hours': { one: '{count} h', other: '{count} h' },
    'left.hoursMinutes': '{hours} h {minutes} min',
  },
  {
    'wait.chipWaiting': 'Czeka na urządzenie',
    'wait.chipBlocked': 'Brak urządzenia',
    'wait.left': 'Czeka jeszcze {left} (do {time}), potem się zatrzyma i będzie można go przekazać.',
    'wait.leftNoHandoff': 'Czeka jeszcze {left} (do {time}), potem się zatrzyma.',
    'wait.leftShort': 'zostało {left}',
    'wait.over': 'Czas oczekiwania minął; za chwilę się zatrzyma.',
    'left.lessThanMinute': 'mniej niż minutę',
    'left.minutes': { one: '{count} minutę', few: '{count} minuty', many: '{count} minut', other: '{count} minuty' },
    'left.hours': { one: '{count} godz.', few: '{count} godz.', many: '{count} godz.', other: '{count} godz.' },
    'left.hoursMinutes': '{hours} godz. {minutes} min',
  },
);
