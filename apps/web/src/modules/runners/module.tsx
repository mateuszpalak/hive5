import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Laptop, Network, SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';
import { DeviceSessionsSlot } from './DeviceSessionsSlot';
import { LocalNoticeWatcher } from './HerdrNotices';
import { HostRunnerSteps } from './HostRunner';
import { OnboardingDeviceStep } from './OnboardingDeviceStep';
import { OrcaHandoffPanel } from './OrcaHandoffPanel';
import { runnersMessages } from './messages';
import { TailscalePanel } from './TailscaleSettings';
import { vpsMessages } from './vps.messages';
import { runnersOnboardingFacts, runnersProvides } from './provides';

const { t } = runnersMessages;

export default defineWebModule({
  id: 'runners',
  provides: runnersProvides,
  onboardingFacts: runnersOnboardingFacts,
  slots: {
    'task.panel': [{ id: 'runners.orca-handoff', order: 30, component: OrcaHandoffPanel }],
    'devices.hostRunner': [{ id: 'runners.host-runner', order: 10, component: HostRunnerSteps }],
    'onboarding.device': [{ id: 'runners.onboarding-device', order: 10, component: OnboardingDeviceStep }],
    'agents.device.sessions': [{ id: 'runners.device-sessions', order: 10, component: DeviceSessionsSlot }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') }),
    createRoute({ getParentRoute: () => parent, path: '/herdr/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./HerdrLivePage'), 'HerdrLivePage') }),
    createRoute({ getParentRoute: () => parent, path: '/orca/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./OrcaPreviewPage'), 'OrcaPreviewPage') }),
    createRoute({ getParentRoute: () => parent, path: '/rex/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./RexSessionPage'), 'RexSessionPage') }),
  ],
  sectionRoutes: [
    { path: '/import', nav: '/chat' },
    { path: '/herdr', nav: '/agents' },
    { path: '/orca', nav: '/agents' },
    { path: '/rex', nav: '/agents' },
  ],
  Background: LocalNoticeWatcher,
  settingsPanels: [
    {
      id: 'devices',
      get label() {
        return t('settings.devices');
      },
      icon: Laptop,
      order: 15,
      component: DevicesPanel,
    },
    {
      id: 'tailscale',
      get label() {
        return vpsMessages.t('ts.panel');
      },
      icon: Network,
      order: 60,
      minRole: 'admin',
      component: TailscalePanel,
    },
  ],
  paletteCommands: [
    {
      id: 'runners.claude-import',
      get label() {
        return t('import.command');
      },
      get hint() {
        return t('import.commandHint');
      },
      keywords: ['claude code', 'cli', 'import', 'resume', 'session', 'conversation', 'sesja', 'rozmowa'],
      icon: SquareTerminal,
      to: '/import/claude-code',
    },
  ],
  menuItems: {
    'channel.create': [
      {
        id: 'runners.claude-import',
        get label() {
          return t('import.command');
        },
        icon: SquareTerminal,
        order: 50,
        to: '/import/claude-code',
      },
    ],
  },
});
