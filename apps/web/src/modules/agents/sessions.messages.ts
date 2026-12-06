import { defineMessages } from '@/shell';

/** D80: the Agents section of the sidebar (active sessions by device, with their worktree). */
export const sessionsMessages = defineMessages(
  'agents.sessions',
  {
    heading: 'Working now',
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
