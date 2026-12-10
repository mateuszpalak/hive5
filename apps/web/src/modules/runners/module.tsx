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

/** Runners (PLAN §4a): Settings → Devices (PLQ-534: "Add server (VPS)", Tailscale); PLQ-436: "Import from Claude Code"; PLQ-470: herdr live; PLQ-544: Orca sessions; PLQ-547: Rex sessions; PLQ-546: "Open in Orca" on a task. */
export default defineWebModule({
  id: 'runners',
  // PLQ-635: the device choices and "Add a device" for the shell and other modules
  provides: runnersProvides,
  onboardingFacts: runnersOnboardingFacts,
  // PLQ-546 (D54): "Open in Orca" on a task (experimental feature `orca`)
  slots: {
    'task.panel': [{ id: 'runners.orca-handoff', order: 30, component: OrcaHandoffPanel }],
    // PLQ-580 (D60 h3): this server's host as the admin's runner, with a one-time pairing token
    'devices.hostRunner': [{ id: 'runners.host-runner', order: 10, component: HostRunnerSteps }],
    // D76: the onboarding's "Add a device to run agents" step
    'onboarding.device': [{ id: 'runners.onboarding-device', order: 10, component: OnboardingDeviceStep }],
    // D80: Orca / Rex / herdr sessions in the device groups of the Agents sidebar
    'agents.device.sessions': [{ id: 'runners.device-sessions', order: 10, component: DeviceSessionsSlot }],
  },
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') }),
    // PLQ-470: live view of a herdr session on one of my devices
    createRoute({ getParentRoute: () => parent, path: '/herdr/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./HerdrLivePage'), 'HerdrLivePage') }),
    // PLQ-544: read-only preview of an Orca session on one of my devices
    createRoute({ getParentRoute: () => parent, path: '/orca/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./OrcaPreviewPage'), 'OrcaPreviewPage') }),
    // PLQ-547: a Rex session on one of my devices (live view or preview)
    createRoute({ getParentRoute: () => parent, path: '/rex/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./RexSessionPage'), 'RexSessionPage') }),
  ],
  sectionRoutes: [
    { path: '/import', nav: '/chat' },
    // PLQ-630 (D80): a herdr / Orca / Rex session opens from the Agents sidebar, so its page belongs to Agents
    // (the sidebar keeps Agents and its device groups open instead of jumping to the Dashboard)
    { path: '/herdr', nav: '/agents' },
    { path: '/orca', nav: '/agents' },
    { path: '/rex', nav: '/agents' },
  ],
  // "herdr: <agent> is waiting" / "Orca: …" / "Rex: …" on the Notice Island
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
    // PLQ-534 (D51): Settings → Integrations → Tailscale, org admins only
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
