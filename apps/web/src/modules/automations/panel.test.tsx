import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const pathname = { value: '/automations' };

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
  useAutomations: () => ({ data: [{ id: 'a1', name: 'Ship features', enabled: true, lastStatus: 'ok', projectId: null }] }),
}));

const { AutomationsPanelBlock } = await import('./panel');

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('automations side panel (D117)', () => {
  it('lists the automations on the default page, before the templates', () => {
    setLocalePreference('en');
    pathname.value = '/automations';
    render(<AutomationsPanelBlock />);
    const link = screen.getByText('Ship features').closest('a');
    expect(link?.getAttribute('href')).toBe('/automations/a1');
    const sections = screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'));
    expect(sections).toEqual(['Automations', 'Templates']);
  });

  it('marks the open automation and keeps the templates', () => {
    setLocalePreference('en');
    pathname.value = '/automations/a1';
    render(<AutomationsPanelBlock />);
    expect(screen.getByRole('region', { name: 'Templates' })).toBeTruthy();
    expect(screen.getByText('Ship features').closest('a')?.getAttribute('aria-current')).toBe('page');
  });
});
