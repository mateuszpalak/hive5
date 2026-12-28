import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DashboardSettings } from '@hive/contracts';
import { DashboardGrid } from './DashboardGrid';
import type { ResolvedWidget } from './logic';

const session = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}), wide: false }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ settings: session.settings, updateSettings: session.updateSettings }),
  useMediaQuery: () => session.wide,
}));

import { DashboardCustomizePanel } from './CustomizePanel';

const START: ResolvedWidget[] = [
  { id: 'decisions', label: 'Decyzje', visible: true },
  { id: 'agents', label: 'Agenty', visible: true },
  { id: 'limits', label: 'Limity', visible: false },
  { id: 'activity', label: 'Aktywność', visible: true },
];

afterEach(() => {
  cleanup();
  session.settings = {};
  session.updateSettings.mockClear();
  session.wide = false;
});

describe('DashboardGrid', () => {
  const order = () => [...document.querySelectorAll('[data-widget]')].map((el) => el.getAttribute('data-widget'));
  const renderGrid = () => render(<DashboardGrid widgets={START} render={(id) => <div data-testid={`w-${id}`}>{id}</div>} />);

  it('shows only visible widgets and no edit controls', () => {
    renderGrid();
    expect(screen.queryByTestId('w-limits')).toBeNull();
    expect(screen.queryByRole('button', { name: /Przenieś/ })).toBeNull();
  });

  it('puts the setup card under Needs you only when something waits, without remounting it (PLQ-905)', () => {
    const mounted = vi.fn();
    const Setup = () => {
      useEffect(() => mounted(), []);
      return <p>setup</p>;
    };
    const grid = (waits: boolean) => <DashboardGrid widgets={START} render={(id) => <div>{id}</div>} lead={<Setup />} leadAfterNeeds={waits} />;
    const texts = () => [...document.querySelectorAll('[data-widget], [data-home-lead]')].map((el) => el.textContent);
    const { rerender } = render(grid(false));
    expect(texts()).toEqual(['setup', 'decisions', 'agents', 'activity']);
    rerender(grid(true));
    expect(texts()).toEqual(['decisions', 'setup', 'agents', 'activity']);
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it('on a wide screen puts Live beside the main column (PLQ-697)', () => {
    session.wide = true;
    renderGrid();
    expect(order()).toEqual(['decisions', 'activity', 'agents']);
    expect(screen.getByTestId('w-agents').closest('[data-widget]')!.parentElement!.className).toContain('lg:w-75');
  });

  it('on a phone shows Needs you, then Live, then the rest (PLQ-697)', () => {
    renderGrid();
    expect(order()).toEqual(['decisions', 'agents', 'activity']);
  });
});

describe('„Dostosuj pulpit” dialog body (PLQ-443, D61)', () => {
  const savedWidgets = () => (session.updateSettings.mock.calls.at(-1)?.[0] as { dashboard: DashboardSettings } | undefined)?.dashboard.widgets?.map((w) => `${w.id}${w.visible ? '' : '-'}`);
  const setup = () => {
    session.settings = { dashboard: { askAgentId: { o1: 'a1' }, widgets: START.map(({ id, visible }) => ({ id, visible })) } };
    return render(<DashboardCustomizePanel />);
  };

  const before = (a: string, b: string) => {
    const list = savedWidgets() ?? [];
    return list.findIndex((w) => w.startsWith(a)) < list.findIndex((w) => w.startsWith(b));
  };

  it('reads each dashboard setting on its own and keeps what a newer client stored', () => {
    session.settings = {
      dashboard: {
        widgets: [
          { id: 'limits', visible: false },
          { id: 'future', visible: true },
        ],
        askAgentId: 7,
        newerKey: { x: 1 },
      },
    };
    render(<DashboardCustomizePanel />);
    expect(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }));
    const patch = JSON.parse(JSON.stringify(session.updateSettings.mock.calls.at(-1)![0])) as { dashboard: Record<string, unknown> };
    expect(patch.dashboard['askAgentId']).toBeUndefined();
    expect(patch.dashboard['newerKey']).toEqual({ x: 1 });
    expect(savedWidgets()).toContain('limits');
    expect(savedWidgets()).toContain('future');
  });

  it('shows the default list when the saved widgets are malformed', () => {
    session.settings = { dashboard: { widgets: 'not a list', askAgentId: { o1: 'a1' } } };
    render(<DashboardCustomizePanel />);
    expect(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }));
    const patch = session.updateSettings.mock.calls.at(-1)![0] as { dashboard: DashboardSettings };
    expect(patch.dashboard.askAgentId).toEqual({ o1: 'a1' });
    expect(savedWidgets()).toContain('limits-');
  });

  it('saves visibility right away, keeping the other dashboard settings', () => {
    setup();
    fireEvent.click(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }));
    const patch = session.updateSettings.mock.calls.at(-1)![0] as { dashboard: DashboardSettings };
    expect(patch.dashboard.askAgentId).toEqual({ o1: 'a1' });
    expect(savedWidgets()).toContain('limits');
    expect(savedWidgets()).not.toContain('limits-');
  });

  it('reorders with the arrow buttons and ↑ / ↓ on the handle, and announces the position', () => {
    setup();
    const decisions = 'Czeka na Ciebie';
    fireEvent.click(screen.getByRole('button', { name: `Przesuń niżej: ${decisions}` }));
    expect(before('recap', 'decisions')).toBe(true);
    expect(screen.getByText(new RegExp(`^${decisions}: pozycja \\d+ z \\d+\\.$`))).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: `Przenieś widżet ${decisions}` }), { key: 'ArrowUp' });
    expect(before('decisions', 'recap')).toBe(true);
  });

  it('„Domyślny układ” saves the default layout', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Domyślny układ' }));
    expect(savedWidgets()?.every((w) => !w.endsWith('-'))).toBe(true);
  });
});
