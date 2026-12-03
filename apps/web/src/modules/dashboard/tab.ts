/**
 * The Dashboard's view (D59): read from the URL only. `/dashboard` opens the Overview (also what the
 * sidebar's "Dashboard" row opens), `/dashboard?tab=inbox` the Inbox (tab bar, notifications, status
 * bar). Without the Inbox preview feature there is only the Overview.
 */
export type DashboardTab = 'overview' | 'inbox';

export function dashboardTab(param: unknown, inboxOn: boolean): DashboardTab {
  return inboxOn && param === 'inbox' ? 'inbox' : 'overview';
}
