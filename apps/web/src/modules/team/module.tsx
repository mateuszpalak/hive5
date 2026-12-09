import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { defineWebModule, useWsEvent } from '@/shell';
import { teamMessages } from './messages';
import { TeamSettingsPanel } from './SettingsPanel';
import { TeamLimitsLink } from './TeamLimitsLink';
import { HandoffNoticeActions, HandoffNoticeAvatar } from './notice';
import { HandoffButton, HandoffDialog } from './HandoffDialog';

/** keep team views fresh: handoff requests and limit changes arrive over WS */
function TeamRealtime() {
  const qc = useQueryClient();
  useWsEvent('team.handoff.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('team.settings.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('agent.provider.limits', () => void qc.invalidateQueries({ queryKey: ['team', 'limits'] }));
  return null;
}

/** Team (PLAN §5a): "Team limits", handoff requests, sharing settings. */
export default defineWebModule({
  id: 'team',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/team', component: lazyRouteComponent(() => import('./TeamPage'), 'TeamPage') })],
  // "Team limits" has no nav item of its own: it belongs to the Dashboard, whose "My limits" card links to it
  // (`dashboard.limits`, D59)
  sectionRoutes: [{ path: '/team', nav: '/dashboard' }],
  // PLQ-635: "Hand off…" on tasks, runs, workflow steps and chat (`HandoffButton` / `HandoffDialog` from '@/shell')
  provides: { HandoffButton, HandoffDialog },
  settingsPanels: [
    {
      id: 'team',
      get label() {
        return teamMessages.t('teamLimits');
      },
      icon: Users,
      order: 12,
      component: TeamSettingsPanel,
    },
  ],
  slots: {
    'dashboard.limits': [{ id: 'team.limits', order: 10, component: TeamLimitsLink }],
    // idea U4: accept / decline a handoff request in the Notice Island
    'notice.avatar': [{ id: 'team.handoff', order: 30, component: HandoffNoticeAvatar }],
    'notice.actions': [{ id: 'team.handoff', order: 30, component: HandoffNoticeActions }],
  },
  Background: TeamRealtime,
});
