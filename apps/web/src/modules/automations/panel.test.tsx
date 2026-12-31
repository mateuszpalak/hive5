import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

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
});

describe('automations in the menu (D117, D236)', () => {
  it('does not repeat the list on the list page', () => {
    pathname.value = '/automations';
    const { container } = render(<AutomationsPanelBlock />);
    expect(container.innerHTML).toBe('');
  });

  it('lists the automations on an automation page and marks the open one', () => {
    pathname.value = '/automations/a1';
    render(<AutomationsPanelBlock />);
    const link = screen.getByText('Ship features').closest('a');
    expect(link?.getAttribute('href')).toBe('/automations/a1');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });
});
