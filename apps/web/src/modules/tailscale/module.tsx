import { defineWebModule } from '@/shell';
import { useTailscaleValue } from './settings-values';
import { tailscaleMessages } from './messages';
import { TailscalePanel } from './TailscaleSettings';

export default defineWebModule({
  id: 'tailscale',
  settingsSections: [
    {
      id: 'tailscale',
      get label() {
        return tailscaleMessages.t('panel');
      },
      get hint() {
        return tailscaleMessages.t('panelHint');
      },
      order: 60,
      panel: 'integrations',
      scope: 'org',
      keywords: ['vpn', 'tailnet', 'sieć', 'network'],
      minRole: 'admin',
      component: TailscalePanel,
      useValue: useTailscaleValue,
    },
  ],
});
