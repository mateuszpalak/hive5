import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const setFilter = vi.hoisted(() => vi.fn());
vi.mock('./sidebar-filter', async () => ({ ...(await vi.importActual<object>('./sidebar-filter')), useSidebarFilter: () => ['all', setFilter] }));
vi.mock('./modules', () => ({ moduleOf: () => 'chat', sidebarCountHooks: [() => ({ unread: 2 })] }));
vi.mock('@/lib/org-modules', () => ({ useModulesOff: () => new Set() }));

const { SidebarFilters } = await import('./SidebarFilters');

afterEach(cleanup);

it('offers every conversation filter in one menu, with its count, by keyboard (PLQ-856)', () => {
  render(<SidebarFilters />);
  fireEvent.click(screen.getByRole('button', { name: 'Filtr rozmów: Wszystkie' }));
  expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Wszystkie', 'Nieprzeczytane2', 'Wzmianki', 'DM', 'Agenty']);
  fireEvent.keyDown(document, { key: 'ArrowDown' });
  fireEvent.keyDown(document, { key: 'ArrowDown' });
  fireEvent.keyDown(document, { key: 'Enter' });
  expect(setFilter).toHaveBeenCalledWith('unread');
});
