export type DashboardTab = 'overview' | 'inbox';

export function dashboardTab(param: unknown, inboxOn: boolean): DashboardTab {
  return inboxOn && param === 'inbox' ? 'inbox' : 'overview';
}
