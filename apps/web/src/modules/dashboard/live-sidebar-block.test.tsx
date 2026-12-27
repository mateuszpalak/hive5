import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({ items: [] as { id: string; name: string; status: string; runId: string | null }[] }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  SidebarHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  SidebarItem: ({ label, trailing }: { label: ReactNode; trailing: ReactNode }) => (
    <button type="button">
      {label} {trailing}
    </button>
  ),
  useAgentList: () => ({ data: [] }),
  useSession: () => ({ project: null }),
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('./dashboard-query', () => ({ useDashboardData: () => ({ data: { counters: { agents: { items: h.items } } } }) }));

import { LiveSidebarBlock } from './LiveSidebarBlock';

afterEach(cleanup);

describe('Live in the Home panel', () => {
  it('takes no room when no agent is working or waiting', () => {
    h.items = [];
    const { container } = render(<LiveSidebarBlock />);
    expect(container.innerHTML).toBe('');
  });

  it('lists an agent that waits for a person', () => {
    h.items = [{ id: 'a1', name: 'Bug Triager', status: 'blocked', runId: 'r1' }];
    render(<LiveSidebarBlock />);
    expect(screen.getByRole('heading', { name: 'Na żywo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bug Triager Czeka na Ciebie' })).toBeTruthy();
  });
});
