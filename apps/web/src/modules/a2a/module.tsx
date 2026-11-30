import { Waypoints } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { A2APanel } from './A2APanel';
import { a2aMessages } from './messages';

/** A2A (Agent2Agent): Ustawienia → A2A — publish Hive5 agents, connect remote agents. */
export default defineWebModule({
  id: 'a2a',
  settingsPanels: [
    {
      id: 'a2a',
      get label() {
        return a2aMessages.t('settings.label');
      },
      icon: Waypoints,
      order: 35,
      component: A2APanel,
    },
  ],
});
