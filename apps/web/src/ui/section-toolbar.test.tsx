import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { SectionToolbar } from './SectionToolbar';

afterEach(cleanup);

function Harness({ onOuterKey, initial = '' }: { onOuterKey?: () => void; initial?: string }) {
  const [q, setQ] = useState(initial);
  return (
    <div onKeyDown={(e) => e.key === 'Escape' && onOuterKey?.()}>
      <SectionToolbar
        search={{ value: q, onChange: setQ, placeholder: 'Search agents…', label: 'Search agents', hint: 'Name or role' }}
        filters={<span>filters</span>}
        actions={<button type="button">New group</button>}
      />
      <p data-testid="q">{q}</p>
    </div>
  );
}

describe('SectionToolbar', () => {
  it('renders the search (a search landmark, placeholder, hint), filters and actions', () => {
    render(<Harness />);
    expect(screen.getByRole('search')).toBeTruthy();
    const box = screen.getByRole('searchbox', { name: 'Search agents' });
    expect(box.getAttribute('placeholder')).toBe('Search agents…');
    expect(box.getAttribute('title')).toBe('Name or role');
    expect(screen.getByText('filters')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New group' })).toBeTruthy();
    // no clear button while the field is empty
    expect(screen.queryByRole('button', { name: 'Wyczyść wyszukiwanie' })).toBeNull();
  });

  it('the clear button empties the field and keeps the focus in it', () => {
    render(<Harness />);
    const box = screen.getByRole('searchbox', { name: 'Search agents' });
    fireEvent.change(box, { target: { value: 'ala' } });
    expect(screen.getByTestId('q').textContent).toBe('ala');
    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść wyszukiwanie' }));
    expect(screen.getByTestId('q').textContent).toBe('');
    expect(document.activeElement).toBe(box);
  });

  it('Esc clears a filled field without reaching the page; on an empty field it goes on', () => {
    const outer = vi.fn();
    render(<Harness initial="ala" onOuterKey={outer} />);
    const box = screen.getByRole('searchbox', { name: 'Search agents' });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.getByTestId('q').textContent).toBe('');
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(outer).toHaveBeenCalledOnce();
  });

  it('works as a filter-only row (no search field)', () => {
    render(<SectionToolbar filters={<select aria-label="Status" />} />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeTruthy();
  });
});
