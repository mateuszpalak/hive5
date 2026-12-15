import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { defineWebModule, useWsEvent } from '@/shell';
import { teamMessages } from './messages';
import { TeamSettingsPanel } from './SettingsPanel';
import { TeamLimitsLink } from './TeamLimitsLink';
import { HandoffNoticeActions, HandoffNoticeAvatar } from './notice';
import { HandoffButton, HandoffDialog } from './HandoffDialog';

function TeamRealtime() {
  const qc = useQueryClient();
  useWsEvent('team.handoff.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('team.settings.changed', () => void qc.invalidateQueries({ queryKey: ['team'] }));
  useWsEvent('agent.provider.limits', () => void qc.invalidateQueries({ queryKey: ['team', 'limits'] }));
  return null;
}

export default defineWebModule({
  id: 'team',
  routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/team', component: lazyRouteComponent(() => import('./TeamPage'), 'TeamPage') })],
  sectionRoutes: [
    {
      path: '/team',
      nav: '/dashboard',
      view: {
        id: 'team',
        get label() {
          return teamMessages.t('page.title');
        },
      },
    },
  ],
  provides: { HandoffButton, HandoffDialog },
  settingsPanels: [
    {
      id: 'team',
      get label() {
        return teamMessages.t('teamLimits');
      },
      get hint() {
        return teamMessages.t('teamLimitsHint');
      },
      icon: Users,
      order: 12,
      group: 'team',
      scope: 'personal',
      keywords: ['limit', 'udostępnij', 'share', 'przekaż pracę', 'handoff', 'zlecenie', 'request'],
      component: TeamSettingsPanel,
    },
  ],
  slots: {
    'dashboard.limits': [{ id: 'team.limits', order: 10, component: TeamLimitsLink }],
    'notice.avatar': [{ id: 'team.handoff', order: 30, component: HandoffNoticeAvatar }],
    'notice.actions': [{ id: 'team.handoff', order: 30, component: HandoffNoticeActions }],
  },
  Background: TeamRealtime,
});
