import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Laptop, SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';
import { HerdrNoticeWatcher } from './HerdrNotices';
import { runnersMessages } from './messages';

const { t } = runnersMessages;

/** Runners (PLAN §4a): Settings → Devices; PLQ-436: "Import from Claude Code"; PLQ-470: herdr live. */
export default defineWebModule({
  id: 'runners',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') }),
    // PLQ-470: live view of a herdr session on one of my devices
    createRoute({ getParentRoute: () => parent, path: '/herdr/$deviceId/$sessionId', component: lazyRouteComponent(() => import('./HerdrLivePage'), 'HerdrLivePage') }),
  ],
  sectionRoutes: [
    { path: '/import', nav: '/chat' },
    { path: '/herdr', nav: '/dashboard' },
  ],
  // "herdr: <agent> is waiting" on the Notice Island
  Background: HerdrNoticeWatcher,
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
