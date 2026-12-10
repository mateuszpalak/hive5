import { Network } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { tailscaleMessages } from './messages';
import { TailscalePanel } from './TailscaleSettings';

export default defineWebModule({
  id: 'tailscale',
  settingsPanels: [
    {
      id: 'tailscale',
      get label() {
        return tailscaleMessages.t('panel');
      },
      icon: Network,
      order: 60,
      minRole: 'admin',
      component: TailscalePanel,
    },
  ],
});
