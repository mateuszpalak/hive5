import { defineMessages } from '@/shell';

export const agentCountMessages = defineMessages(
  'agents.counts',
  {
    agentsWaiting: { one: '{count} agent waiting for a person', other: '{count} agents waiting for a person' },
    approvals: { one: '{count} tool approval', other: '{count} tool approvals' },
  },
  {
    agentsWaiting: { one: '{count} agent czeka na człowieka', few: '{count} agenty czekają na człowieka', many: '{count} agentów czeka na człowieka', other: '{count} agenta czeka na człowieka' },
    approvals: { one: '{count} zgoda na narzędzie', few: '{count} zgody na narzędzie', many: '{count} zgód na narzędzie', other: '{count} zgody na narzędzie' },
  },
);
