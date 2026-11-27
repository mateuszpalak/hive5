import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DashboardGrid } from './DashboardGrid';
import type { ResolvedWidget } from './logic';

const START: ResolvedWidget[] = [
  { id: 'decisions', label: 'Decyzje', visible: true },
  { id: 'agents', label: 'Agenci', visible: true },
  { id: 'limits', label: 'Limity', visible: false },
  { id: 'activity', label: 'Aktywność', visible: true },
];

let current: ResolvedWidget[] = START;
function Harness({ editing = true }: { editing?: boolean }) {
  const [list, setList] = useState(START);
  current = list;
  return <DashboardGrid widgets={list} editing={editing} onChange={setList} render={(id) => <div data-testid={`w-${id}`}>{id}</div>} />;
}
const order = () => current.map((w) => w.id);

afterEach(cleanup);

describe('DashboardGrid', () => {
  it('shows only visible widgets, with the lone half widget stretched to the full row', () => {
    render(<Harness editing={false} />);
    expect(screen.queryByTestId('w-limits')).toBeNull();
    expect(screen.getByTestId('w-agents').parentElement!.className).not.toContain('lg:col-span-2');
    expect(screen.getByTestId('w-decisions').parentElement!.className).toContain('lg:col-span-2');
    expect(screen.queryByRole('button', { name: /Przenieś/ })).toBeNull();
  });

  it('reorders with arrow keys on the handle, skipping hidden widgets, and announces the position', () => {
    render(<Harness />);
    const handle = screen.getByRole('button', { name: 'Przenieś widżet Agenci' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(order()).toEqual(['decisions', 'limits', 'activity', 'agents']);
    expect(screen.getByText('Agenci: pozycja 3 z 3.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Przenieś widżet Agenci' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Przenieś widżet Agenci' }), { key: 'ArrowDown' });
    expect(screen.getByText('Agenci jest już ostatni.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Przesuń wyżej: Aktywność' }));
    expect(order()).toEqual(['activity', 'decisions', 'limits', 'agents']);
    expect((screen.getByRole('button', { name: 'Przesuń wyżej: Aktywność' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides and shows widgets from edit mode', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Ukryj widżet Decyzje' }));
    expect(current.find((w) => w.id === 'decisions')!.visible).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pokaż widżet Decyzje' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż widżet Limity' }));
    expect(current.find((w) => w.id === 'limits')!.visible).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Przenieś widżet Limity' }));
  });
});
