import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { defineWebModule, useWsEvent } from '@/shell';
import { TeamSettingsPanel } from './SettingsPanel';

/** keep team views fresh: handoff requests and limit changes arrive over WS */
function TeamRealtime() {
  const qc = useQueryClient();
  useWsEvent('team.handoff.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('team.settings.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('agent.provider.limits', () => void qc.invalidateQueries({ queryKey: ['team', 'limits'] }));
  return null;
}

/** Team (PLAN §5a): „Limity zespołu”, handoff requests, sharing settings. */
export default defineWebModule({
  id: 'team',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/team', component: lazyRouteComponent(() => import('./TeamPage'), 'TeamPage') })],
  settingsPanels: [{ id: 'team', label: 'Limity zespołu', icon: Users, order: 12, component: TeamSettingsPanel }],
  Background: TeamRealtime,
});
