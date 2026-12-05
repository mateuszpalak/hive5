import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { SectionToolbar } from './SectionToolbar';
import { Tabs } from './Tabs';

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

  describe('the filter row on a phone (one line that scrolls sideways)', () => {
    const items = ['all', 'mentions', 'threads', 'needs_action', 'agent_activity', 'reminders'].map((id) => ({ id, label: id }));
    function Filters({ value = 'all' }: { value?: string }) {
      return <SectionToolbar filters={<Tabs variant="pill" value={value} onChange={() => {}} items={items} />} actions={<button type="button">Mark all read</button>} />;
    }
    /** jsdom has no layout: a 200 px wide box over 600 px of pills, each 100 px wide */
    function fakeLayout(box: HTMLElement) {
      Object.defineProperty(box, 'clientWidth', { configurable: true, value: 200 });
      Object.defineProperty(box, 'scrollWidth', { configurable: true, value: 600 });
      box.getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 40, width: 200, height: 40, x: 0, y: 0, toJSON: () => ({}) });
      box.querySelectorAll<HTMLElement>('[role="tab"]').forEach((tab, i) => {
        tab.getBoundingClientRect = () => {
          const left = i * 100 - box.scrollLeft;
          return { left, right: left + 100, top: 0, bottom: 40, width: 100, height: 40, x: left, y: 0, toJSON: () => ({}) };
        };
      });
    }
    const scrollBox = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-filter-scroll]')!;

    it('scrolls sideways below sm and wraps from sm up; its items keep their width', () => {
      const { container } = render(<Filters />);
      const cls = scrollBox(container).className;
      for (const c of ['flex-wrap', 'max-sm:flex-nowrap', 'max-sm:overflow-x-auto', 'max-sm:[&>*]:shrink-0']) expect(cls.split(' ')).toContain(c);
      // the row (not the page) scrolls: no sideways scroll from sm up
      expect(cls).not.toMatch(/(^| )overflow-x-auto/);
      const row = container.querySelector<HTMLElement>('[data-filter-row]')!;
      expect(row.className).toContain('max-sm:basis-40');
      // every filter stays reachable: all pills are rendered, the tablist keeps its semantics
      expect(screen.getAllByRole('tab')).toHaveLength(items.length);
      expect(screen.getByRole('tab', { selected: true }).textContent).toBe('all');
    });

    it('under a search the filters take their own line on a phone', () => {
      const { container } = render(<SectionToolbar search={{ value: '', onChange: () => {}, placeholder: 'Search tasks…', label: 'Search tasks' }} filters={<select aria-label="Assignee" />} />);
      expect(container.querySelector<HTMLElement>('[data-filter-row]')!.className).toContain('max-sm:basis-full');
    });

    it('shows the fade and chevron only at a clipped edge', () => {
      const { container } = render(<Filters />);
      const box = scrollBox(container);
      fakeLayout(box);
      fireEvent.scroll(box);
      const [start, end] = [...container.querySelectorAll<HTMLElement>('[data-filter-row] > div:not([data-filter-scroll])')];
      expect(start!.className).toContain('invisible');
      expect(end!.className).toContain('opacity-100');
      box.scrollLeft = 400;
      fireEvent.scroll(box);
      expect(start!.className).toContain('opacity-100');
      expect(end!.className).toContain('invisible');
    });

    it('keeps the selected filter in view when it changes, scrolling only the row', () => {
      const { container, rerender } = render(<Filters />);
      const box = scrollBox(container);
      fakeLayout(box);
      rerender(<Filters value="reminders" />);
      // "reminders" is the 6th pill (500-600 px): its right edge ends 32 px clear of the fade
      expect(box.scrollLeft).toBe(600 - 200 + 32);
      rerender(<Filters value="all" />);
      expect(box.scrollLeft).toBe(0);
    });
  });
});
