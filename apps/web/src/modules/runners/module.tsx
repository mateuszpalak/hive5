import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Laptop, Network, SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';
import { LocalNoticeWatcher } from './HerdrNotices';
import { runnersMessages } from './messages';
import { TailscalePanel } from './TailscaleSettings';
import { vpsMessages } from './vps.messages';

const { t } = runnersMessages;

/** Runners (PLAN §4a): Settings → Devices (PLQ-534: "Add server (VPS)", Tailscale); PLQ-436: "Import from Claude Code"; PLQ-470: herdr live; PLQ-544: Orca sessions. */
export default defineWebModule({
  id: 'runners',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') }),
    // PLQ-470: live view of a herdr session on one of my devices
    createRoute({ getParentRoute: () => parent, path: '/herdr/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./HerdrLivePage'), 'HerdrLivePage') }),
    // PLQ-544: read-only preview of an Orca session on one of my devices
    createRoute({ getParentRoute: () => parent, path: '/orca/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./OrcaPreviewPage'), 'OrcaPreviewPage') }),
  ],
  sectionRoutes: [
    { path: '/import', nav: '/chat' },
    { path: '/herdr', nav: '/dashboard' },
    { path: '/orca', nav: '/dashboard' },
  ],
  // "herdr: <agent> is waiting" / "Orca: <agent> is waiting" on the Notice Island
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
