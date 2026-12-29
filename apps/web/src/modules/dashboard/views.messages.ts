import { defineMessages } from '@/shell';

export const dashboardViewMessages = defineMessages(
  'dashboard.views',
  {
    needs: 'Waiting for you',
    inboxCount: { one: '{count} item unread or waiting for a decision', other: '{count} items unread or waiting for a decision' },
  },
  {
    needs: 'Czeka na Ciebie',
    inboxCount: {
      one: '{count} pozycja nieprzeczytana lub czekająca na decyzję',
      few: '{count} pozycje nieprzeczytane lub czekające na decyzję',
      many: '{count} pozycji nieprzeczytanych lub czekających na decyzję',
      other: '{count} pozycji nieprzeczytanej lub czekającej na decyzję',
    },
  },
);
