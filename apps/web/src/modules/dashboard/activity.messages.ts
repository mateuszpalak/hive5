import { defineMessages } from '@/shell';

export const activityMessages = defineMessages(
  'dashboard.activity',
  {
    more: { one: 'Show {count} more', other: 'Show {count} more' },
    failed: { one: '{count} failed', other: '{count} failed' },
  },
  {
    more: { one: 'Pokaż {count} więcej', few: 'Pokaż {count} więcej', many: 'Pokaż {count} więcej', other: 'Pokaż {count} więcej' },
    failed: { one: '{count} nieudane', few: '{count} nieudane', many: '{count} nieudanych', other: '{count} nieudanego' },
  },
);
