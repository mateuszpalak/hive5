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
      icon: Waypoints,
      order: 35,
      component: A2APanel,
    },
  ],
});
