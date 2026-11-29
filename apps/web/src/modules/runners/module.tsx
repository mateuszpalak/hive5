import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Laptop, SquareTerminal } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { DevicesPanel } from './DevicesPanel';

/** Runners (PLAN §4a): Ustawienia → Urządzenia; PLQ-436: „Importuj z Claude Code”. */
export default defineWebModule({
  id: 'runners',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/import/claude-code', component: lazyRouteComponent(() => import('./ClaudeImportPage'), 'ClaudeImportPage') })],
  sectionRoutes: [{ path: '/import', nav: '/chat' }],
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
