import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const pathname = { value: '/automations' };
const AUTOMATION = { id: 'a1', name: 'Ship features', enabled: true, lastStatus: 'ok', projectId: null };
const automations = { data: [AUTOMATION] };

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, ...rest }: { children: ReactNode; params?: { automationId?: string }; 'aria-current'?: 'page' }) => (
    <a href={`/automations/${params?.automationId ?? 'new'}`} aria-current={rest['aria-current']}>
      {children}
    </a>
  ),
  useNavigate: () => () => undefined,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: pathname.value } }),
}));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ project: null }), SidebarAddButton: () => null }));
vi.mock('./api', () => ({
  useAutomations: () => automations,
}));

const { AutomationsPanelBlock } = await import('./panel');

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
  automations.data = [AUTOMATION];
});

describe('automations side panel (D117)', () => {
  it('does not repeat the list on the list page and folds the templates into one row that opens them', () => {
    setLocalePreference('en');
    pathname.value = '/automations';
    render(<AutomationsPanelBlock />);
    expect(screen.queryByText('Ship features')).toBeNull();
    const row = screen.getByRole('button', { name: 'Templates' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Daily digest')).toBeTruthy();
  });

  it('shows the templates open while there are no automations', () => {
    setLocalePreference('en');
    pathname.value = '/automations';
    automations.data = [];
    render(<AutomationsPanelBlock />);
    expect(screen.getByRole('region', { name: 'Templates' })).toBeTruthy();
    expect(screen.getByText('Daily digest')).toBeTruthy();
  });

  it('lists the automations on an automation page, marks the open one and keeps the templates', () => {
    setLocalePreference('en');
    pathname.value = '/automations/a1';
    render(<AutomationsPanelBlock />);
    expect(screen.getByRole('button', { name: 'Templates' })).toBeTruthy();
    const link = screen.getByText('Ship features').closest('a');
    expect(link?.getAttribute('href')).toBe('/automations/a1');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });
});
