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
      get hint() {
        return tailscaleMessages.t('panelHint');
      },
      icon: Network,
      order: 60,
      group: 'connections',
      scope: 'org',
      keywords: ['vpn', 'tailnet', 'sieć', 'network'],
      minRole: 'admin',
      component: TailscalePanel,
    },
  ],
});
