import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DashboardSettings } from '@hive/contracts';
import { DashboardGrid } from './DashboardGrid';
import type { ResolvedWidget } from './logic';

const session = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, updateSettings: vi.fn(async (_patch: Record<string, unknown>) => {}) }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ settings: session.settings, updateSettings: session.updateSettings }) }));

import { DashboardCustomizePanel } from './CustomizePanel';

const START: ResolvedWidget[] = [
  { id: 'decisions', label: 'Decyzje', visible: true },
  { id: 'agents', label: 'Agenci', visible: true },
  { id: 'limits', label: 'Limity', visible: false },
  { id: 'activity', label: 'Aktywność', visible: true },
];

afterEach(() => {
  cleanup();
  session.settings = {};
  session.updateSettings.mockClear();
});

describe('DashboardGrid', () => {
  it('shows only visible widgets, with the lone half widget stretched to the full row, and no edit controls', () => {
    render(<DashboardGrid widgets={START} render={(id) => <div data-testid={`w-${id}`}>{id}</div>} />);
    expect(screen.queryByTestId('w-limits')).toBeNull();
    expect(screen.getByTestId('w-agents').parentElement!.className).not.toContain('lg:col-span-2');
    expect(screen.getByTestId('w-decisions').parentElement!.className).toContain('lg:col-span-2');
    expect(screen.queryByRole('button', { name: /Przenieś/ })).toBeNull();
  });
});

describe('„Dostosuj pulpit” in the right sidebar (PLQ-443)', () => {
  const savedWidgets = () => (session.updateSettings.mock.calls.at(-1)?.[0] as { dashboard: DashboardSettings } | undefined)?.dashboard.widgets?.map((w) => `${w.id}${w.visible ? '' : '-'}`);
  const setup = () => {
    session.settings = { dashboard: { askStay: true, widgets: START.map(({ id, visible }) => ({ id, visible })) } };
    return render(<DashboardCustomizePanel />);
  };

  const before = (a: string, b: string) => {
    const list = savedWidgets() ?? [];
    return list.findIndex((w) => w.startsWith(a)) < list.findIndex((w) => w.startsWith(b));
  };

  it('saves visibility right away, keeping the other dashboard settings', () => {
    setup();
    fireEvent.click(screen.getByRole('switch', { name: 'Pokaż widżet Moje limity Claude' }));
    const patch = session.updateSettings.mock.calls.at(-1)![0] as { dashboard: DashboardSettings };
    expect(patch.dashboard.askStay).toBe(true);
    expect(savedWidgets()).toContain('limits');
    expect(savedWidgets()).not.toContain('limits-');
  });

  it('reorders with the arrow buttons and ↑ / ↓ on the handle, and announces the position', () => {
    setup();
    const decisions = 'Wymaga Twojej decyzji';
    fireEvent.click(screen.getByRole('button', { name: `Przesuń niżej: ${decisions}` }));
    expect(before('counters', 'decisions')).toBe(true);
    expect(screen.getByText(new RegExp(`^${decisions}: pozycja \\d+ z \\d+\\.$`))).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: `Przenieś widżet ${decisions}` }), { key: 'ArrowUp' });
    expect(before('decisions', 'counters')).toBe(true);
  });

  it('„Domyślny układ” saves the default layout', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Domyślny układ' }));
    expect(savedWidgets()?.every((w) => !w.endsWith('-'))).toBe(true);
  });
});
