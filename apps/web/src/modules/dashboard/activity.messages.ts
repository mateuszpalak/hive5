import { defineMessages } from '@/shell';

export const activityMessages = defineMessages(
  'dashboard.activity',
  {
    more: { one: 'Show {count} more', other: 'Show {count} more' },
  },
  {
    more: { one: 'Pokaż {count} więcej', few: 'Pokaż {count} więcej', many: 'Pokaż {count} więcej', other: 'Pokaż {count} więcej' },
  },
);
