import { defineMessages } from '@/shell';

export const sessionsMessages = defineMessages(
  'agents.sessions',
  {
    heading: 'Working now',
    addMachine: 'Add machine',
    empty: 'No agent is working on your devices.',
    nothing: 'Nothing running',
    thisComputer: '{name} (this computer)',
    unknownDevice: 'Another device',
    server: 'Server',
    waiting: 'Waiting for a device',
    offline: 'offline',
    temporary: 'temporary worktree',
    count: { one: '{count} agent', other: '{count} agents' },
  },
  {
    heading: 'Teraz pracują',
    addMachine: 'Dodaj maszynę',
    empty: 'Żaden agent nie pracuje na Twoich urządzeniach.',
    nothing: 'Nic nie działa',
    thisComputer: '{name} (ten komputer)',
    unknownDevice: 'Inne urządzenie',
    server: 'Serwer',
    waiting: 'Czeka na urządzenie',
    offline: 'offline',
    temporary: 'tymczasowy worktree',
    count: { one: '{count} agent', few: '{count} agenty', many: '{count} agentów', other: '{count} agenta' },
  },
);
