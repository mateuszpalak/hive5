import { defineMessages } from '@/shell';

export const workflowsPanelMessages = defineMessages(
  'workflows.panel',
  { recentRuns: 'Recent runs', gatesWaiting: { one: '{count} gate to approve', other: '{count} gates to approve' } },
  {
    recentRuns: 'Ostatnie przebiegi',
    gatesWaiting: { one: '{count} bramka do zatwierdzenia', few: '{count} bramki do zatwierdzenia', many: '{count} bramek do zatwierdzenia', other: '{count} bramki do zatwierdzenia' },
  },
);
