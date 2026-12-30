import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TaskSourceKind } from '@hive/contracts';
import { EMPTY_FILTERS, type TaskFilters } from './logic';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useMediaQuery: () => false,
}));
vi.mock('./api', () => ({
  useAssignees: () => ({ data: { users: [{ kind: 'user', id: 'u1', name: 'Ala Nowak', avatar: null }], agents: [], agentsAvailable: true } }),
}));

const { FilterBar } = await import('./TasksToolbar');

afterEach(cleanup);

function Harness({ initial = EMPTY_FILTERS }: { initial?: TaskFilters }) {
  const [filters, setFilters] = useState(initial);
  const [source, setSource] = useState<'all' | TaskSourceKind>('all');
  return <FilterBar linearProjects={[]} filters={filters} onChange={setFilters} source={source} onSource={setSource} labels={['bug']} shown={1} total={3} />;
}

describe('FilterBar', () => {
  it('keeps the filters folded behind one button until it is clicked', () => {
    render(<Harness />);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filtruj' }));
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
  });

  it('shows each active filter as a removable chip and counts them on the button', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Filtruj' }));
    fireEvent.change(screen.getByLabelText('Przypisanie'), { target: { value: 'user:u1' } });
    fireEvent.change(screen.getByLabelText('Etykiety'), { target: { value: 'bug' } });
    fireEvent.change(screen.getByLabelText('Źródło'), { target: { value: 'linear' } });
    expect(screen.getByTestId('tasks-filter').textContent).toBe('Filtruj3');
    expect(screen.getByText('1 z 3')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Usuń filtr Ala Nowak' }));
    expect(screen.queryByRole('button', { name: 'Usuń filtr Ala Nowak' })).toBeNull();
    expect(screen.getByTestId('tasks-filter').textContent).toBe('Filtruj2');

    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść' }));
    expect(screen.queryByRole('button', { name: /^Usuń filtr/ })).toBeNull();
    expect(screen.queryByText('1 z 3')).toBeNull();
  });

  it('clears the filters but keeps the search text', () => {
    render(<Harness initial={{ ...EMPTY_FILTERS, q: 'login', label: 'bug' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść' }));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('login');
  });
});
