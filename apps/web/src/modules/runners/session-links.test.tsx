import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import type { DeviceLocalSessions, LocalSession } from '@hive/contracts';

/**
 * PLQ-630: a herdr / Orca / Rex session in the Agents sidebar opens its own page (with fixture
 * sessions: no herdr, Orca or Rex runs here), and that page belongs to the Agents section, not the
 * Dashboard (the sidebar used to jump to the Dashboard and the page offered "Back to Dashboard").
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';

const session = (source: LocalSession['source'], id: string, patch: Partial<LocalSession> = {}): LocalSession => ({
  id,
  source,
  workspace: 'default',
  paneId: 'p1',
  workspaceId: 'w',
  tabId: 't',
  agent: 'claude',
  title: null,
  status: 'working',
  cwd: '/r/shop/.worktrees/fix',
  focused: false,
  ...patch,
});
const list = (sessions: LocalSession[]): DeviceLocalSessions[] => [{ deviceId: DEVICE, deviceName: 'MacBook', online: true, available: true, error: null, sessions, updatedAt: null }];

const fixtures = {
  // herdr ids carry ':' and an hc terminal address may carry '/' (both must survive the link)
  herdr: list([session('herdr', 'herdr:default:w1-p2', { title: 'herdr fix' }), session('herdr', 'herdr:hc:term/7', { title: 'herdr hc' })]),
  orca: list([session('orca', 'orca:local:h42', { title: 'orca review', workspace: 'local' })]),
  rex: list([session('rex', 'rex:local:b9', { title: 'rex docs', workspace: 'local' })]),
};

vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    SidebarDetailLink: parts.SidebarDetailLink,
    api: { get: vi.fn() },
    useFeature: () => true,
    useServerCapability: () => true,
    useSession: () => ({ org: { id: 'o1' }, user: { id: 'me' } }),
    useWsEvent: () => undefined,
  };
});
vi.mock('./herdr-live', async (orig) => ({ ...(await orig<object>()), useLocalSessions: () => ({ data: fixtures.herdr }) }));
vi.mock('./orca', async (orig) => ({ ...(await orig<object>()), useOrcaSessions: () => ({ data: fixtures.orca }) }));
vi.mock('./rex', async (orig) => ({ ...(await orig<object>()), useRexSessions: () => ({ data: fixtures.rex }) }));

const { DeviceSessionsSlot } = await import('./DeviceSessionsSlot');

/** what the matched page shows: its route and params (a stand-in for the real lazy page) */
function Page({ route }: { route: string }) {
  const params = useParams({ strict: false });
  return <output data-testid="page">{JSON.stringify({ route, params })}</output>;
}

/** the session routes of the runners module (`module.tsx`), plus `/` and the dashboard */
const SESSION_PATHS = ['/herdr/$deviceId/$sessionId', '/orca/$deviceId/$sessionId', '/rex/$deviceId/$sessionId'] as const;

function renderAt(path: string) {
  const root = createRootRoute({
    component: () => (
      <>
        <nav aria-label="sidebar">
          <DeviceSessionsSlot deviceId={DEVICE} />
        </nav>
        <Outlet />
      </>
    ),
    notFoundComponent: () => <output data-testid="page">not found</output>,
  });
  const routes = [
    createRoute({ getParentRoute: () => root, path: '/', component: () => <Page route="/" /> }),
    createRoute({ getParentRoute: () => root, path: '/dashboard', component: () => <Page route="/dashboard" /> }),
    ...SESSION_PATHS.map((p) => createRoute({ getParentRoute: () => root, path: p, component: () => <Page route={p} /> })),
  ];
  const router = createRouter({ routeTree: root.addChildren(routes), history: createMemoryHistory({ initialEntries: [path] }) });
  render(<RouterProvider router={router} />);
  return router;
}

const shown = () => JSON.parse(screen.getByTestId('page').textContent ?? 'null') as { route: string; params: Record<string, string> };

afterEach(cleanup);

describe('PLQ-630: sessions in the Agents sidebar open their own page', () => {
  it.each([
    ['herdr fix', '/herdr/$deviceId/$sessionId', 'herdr:default:w1-p2'],
    ['herdr hc', '/herdr/$deviceId/$sessionId', 'herdr:hc:term/7'],
    ['orca review', '/orca/$deviceId/$sessionId', 'orca:local:h42'],
    ['rex docs', '/rex/$deviceId/$sessionId', 'rex:local:b9'],
  ])('%s opens %s for that session, marked as the open one', async (label, route, sessionId) => {
    const router = renderAt('/agents');
    const sidebar = await screen.findByRole('navigation', { name: 'sidebar' });
    await act(async () => {
      fireEvent.click(within(sidebar).getByText(label));
    });
    expect(await screen.findByTestId('page')).toBeTruthy();
    expect(shown()).toEqual({ route, params: { deviceId: DEVICE, sessionId } });
    expect(router.state.location.pathname).not.toBe('/');
    expect(within(sidebar).getByText(label).closest('a')?.getAttribute('aria-current')).toBe('page');
    expect(
      within(sidebar)
        .getAllByRole('link')
        .filter((a) => a.getAttribute('aria-current') === 'page'),
    ).toHaveLength(1);
  });
});
