import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

const opened = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, search, ...rest }: { children: ReactNode; to: string; search?: Record<string, unknown> } & Record<string, unknown>) => (
    <a
      {...rest}
      href={`${to}${search ? `?${new URLSearchParams(search as Record<string, string>).toString()}` : ''}`}
      onClick={(e) => {
        e.preventDefault();
        opened.list.push({ to, search });
      }}
    >
      {children}
    </a>
  ),
}));

import { NavTabs } from './NavTabs';

afterEach(() => {
  cleanup();
  opened.list = [];
});

const items = [
  { id: 'workflows', label: 'Definitions', to: '/workflows' },
  { id: 'runs', label: 'Runs', to: '/workflows', search: { tab: 'runs' } },
  { id: 'approvals', label: 'To approve', to: '/workflows', search: { tab: 'approvals' }, count: 3 },
];

describe('<NavTabs> (D59)', () => {
  it('renders a labelled tablist of links to each tab route, the active one selected and the only tab stop', () => {
    render(<NavTabs label="Workflow" value="runs" items={items} />);
    expect(screen.getByRole('tablist', { name: 'Workflow' })).toBeTruthy();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('href'))).toEqual(['/workflows', '/workflows?tab=runs', '/workflows?tab=approvals']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    // the counter that used to sit on the sidebar row
    expect(tabs[2]!.textContent).toBe('To approve3');
  });

  it('moves the focus with the arrow keys, Home and End (wrapping), without navigating', () => {
    render(<NavTabs label="Workflow" value="workflows" items={items} />);
    const tabs = screen.getAllByRole('tab');
    tabs[0]!.focus();
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tabs[2]);
    fireEvent.keyDown(tabs[2]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabs[0]);
    fireEvent.keyDown(tabs[0]!, { key: 'End' });
    expect(document.activeElement).toBe(tabs[2]);
    fireEvent.keyDown(tabs[2]!, { key: 'Home' });
    expect(document.activeElement).toBe(tabs[0]);
    expect(opened.list).toEqual([]);
  });

  it('opens the focused tab with Space (Enter is the link default)', () => {
    render(<NavTabs label="Workflow" value="workflows" items={items} />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Runs' }), { key: ' ' });
    expect(opened.list).toEqual([{ to: '/workflows', search: { tab: 'runs' } }]);
  });

  it('keeps a tab stop when no tab is the current one', () => {
    render(<NavTabs label="Workflow" value={null} items={items} />);
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  });
});
