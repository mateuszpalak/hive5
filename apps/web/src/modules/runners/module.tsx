import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Laptop, SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';
import { HerdrNoticeWatcher } from './HerdrNotices';

/** Runners (PLAN §4a): Ustawienia → Urządzenia; PLQ-436: „Importuj z Claude Code”; PLQ-470: herdr na żywo. */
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
  // „herdr: <agent> czeka” on the Notice Island
  Background: HerdrNoticeWatcher,
  settingsPanels: [{ id: 'devices', label: 'Urządzenia', icon: Laptop, order: 15, component: DevicesPanel }],
  paletteCommands: [
    {
      id: 'runners.claude-import',
      label: 'Importuj z Claude Code',
      hint: 'Rozmowa z Claude Code CLI z Twojego urządzenia',
      keywords: ['claude code', 'cli', 'import', 'resume', 'sesja', 'rozmowa'],
      icon: SquareTerminal,
      to: '/import/claude-code',
    },
  ],
  menuItems: { 'channel.create': [{ id: 'runners.claude-import', label: 'Importuj z Claude Code', icon: SquareTerminal, order: 50, to: '/import/claude-code' }] },
});
