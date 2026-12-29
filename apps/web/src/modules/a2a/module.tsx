import { defineWebModule } from '@/shell';
import { useA2AValue } from './settings-values';
import { A2APanel } from './A2APanel';
import { a2aMessages } from './messages';

export default defineWebModule({
  id: 'a2a',
  settingsSections: [
    {
      id: 'a2a',
      get label() {
        return a2aMessages.t('settings.label');
      },
      get hint() {
        return a2aMessages.t('settings.hint');
      },
      order: 35,
      panel: 'integrations',
      scope: 'org',
      keywords: ['a2a', 'zdalny agent', 'remote agent', 'agent card'],
      component: A2APanel,
      useValue: useA2AValue,
    },
  ],
});
