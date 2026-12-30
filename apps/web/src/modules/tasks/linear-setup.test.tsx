import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ role: 'admin', navigate: vi.fn(), sync: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => h.navigate }));
vi.mock('@/shell', async (original) => ({
  ...(await original<typeof import('@/shell')>()),
  useSession: () => ({ hasRole: (r: string) => r === 'member' || h.role === 'admin' }),
  TopBarActions: () => null,
  usePanelCollapsed: () => [false, () => {}],
}));
vi.mock('./api', () => ({
  useLinearStatus: () => ({ data: { installed: true, configured: false, setupNeeded: true, error: 'Complete the Linear settings: Team' } }),
  useLinearSync: () => ({ mutate: h.sync, isPending: false }),
}));

import { setLocalePreference } from '@/lib/i18n';
import { BoardHeader } from './TasksToolbar';

const openMenu = () => {
  render(<BoardHeader title="Board" projectName="Board" canCreate canEditColumns hasBoards onCreate={() => {}} onColumns={() => {}} onBoards={() => {}} />);
  fireEvent.click(screen.getByTestId('tasks-header-menu'));
  return screen.getByRole<HTMLButtonElement>('menuitem', { name: /Finish connecting Linear/ });
};

beforeEach(() => {
  setLocalePreference('en');
  vi.clearAllMocks();
  h.role = 'admin';
});
afterEach(cleanup);

describe('Linear installed but not set up (PLQ-990)', () => {
  it('leads an admin to the settings of Linear and shows no error', () => {
    const item = openMenu();
    expect(screen.queryByText(/Complete the Linear settings/)).toBeNull();
    fireEvent.click(item);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'automations-integrations', integration: 'linear' } });
    expect(h.sync).not.toHaveBeenCalled();
  });

  it('tells a member who can finish it', () => {
    h.role = 'member';
    expect(openMenu().textContent).toContain('An admin has to add the API key and the team.');
  });
});
