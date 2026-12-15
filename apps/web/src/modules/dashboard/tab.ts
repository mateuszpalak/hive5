export type DashboardTab = 'overview' | 'needs' | 'inbox';

export function dashboardTab(param: unknown, inboxOn: boolean): DashboardTab {
  if (param === 'needs') return 'needs';
  return inboxOn && param === 'inbox' ? 'inbox' : 'overview';
}
