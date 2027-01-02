import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { NavView } from '@/shell';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children, ...rest }: { to: string; search?: Record<string, string>; children: ReactNode }) => (
    <a {...rest} href={search ? `${to}?${new URLSearchParams(search).toString()}` : to}>
      {children}
    </a>
  ),
}));
vi.mock('./views', () => ({
  useTasksViews: (): NavView[] => [
    { id: 'all', label: 'All tasks', to: '/tasks', count: 7 },
    { id: 'mine', label: 'My tasks', to: '/tasks', search: { view: 'mine' }, count: 2 },
    { id: 'source-linear', label: 'Linear', to: '/tasks', search: { source: 'linear' }, count: 4 },
  ],
}));

const { TaskViewTabs } = await import('./TaskViewTabs');

const selected = () => screen.getAllByRole('tab').filter((tab) => tab.getAttribute('aria-selected') === 'true');

describe('task views on the page (D236)', () => {
  afterEach(cleanup);

  it('lists the views and sources with their counts and links', () => {
    render(<TaskViewTabs search={{}} />);
    expect(screen.getAllByRole('tab').map((tab) => [tab.textContent, tab.getAttribute('href')])).toEqual([
      ['All tasks7', '/tasks'],
      ['My tasks2', '/tasks?view=mine'],
      ['Linear4', '/tasks?source=linear'],
    ]);
    expect(selected()[0]?.textContent).toBe('All tasks7');
  });

  it.each([
    [{ view: 'mine' }, 'My tasks2'],
    [{ source: 'linear' }, 'Linear4'],
  ] as const)('marks the open one for %o', (search, text) => {
    render(<TaskViewTabs search={search} />);
    expect(selected().map((tab) => tab.textContent)).toEqual([text]);
  });
});
