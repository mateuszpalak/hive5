import { Waypoints } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { A2APanel } from './A2APanel';
import { a2aMessages } from './messages';

export default defineWebModule({
  id: 'a2a',
  settingsPanels: [
    {
      id: 'a2a',
      get label() {
        return a2aMessages.t('settings.label');
      },
      get hint() {
        return a2aMessages.t('settings.hint');
      },
      icon: Waypoints,
      order: 35,
      group: 'connections',
      scope: 'org',
      keywords: ['a2a', 'zdalny agent', 'remote agent', 'agent card'],
      component: A2APanel,
    },
  ],
});
