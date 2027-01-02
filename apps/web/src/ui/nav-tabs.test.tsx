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

  it('draws every tab as a pill: only the selected one filled, no stroke and no icons on a wide screen (D69, D236)', () => {
    render(<NavTabs label="Workflow" value="runs" items={items} />);
    const [defs, runs, approvals] = screen.getAllByRole('tab');
    for (const tab of [defs!, runs!, approvals!]) expect(tab.className).toMatch(/\brounded-full\b.*\bh-control-md\b|\bh-control-md\b.*\brounded-full\b/);
    const mark = runs!.querySelector('[data-selection-mark]')!;
    expect(mark.className).toContain('bg-selected');
    expect(mark.className).not.toContain('border-border-strong');
    expect(defs!.className).toContain('md:border-transparent');
    expect(defs!.className).toContain('md:[&>svg]:hidden');
    expect(defs!.querySelector('[data-selection-mark]')).toBeNull();
    expect(runs!.className).toContain('text-fg');
    expect(defs!.className).not.toContain('bg-selected');
    expect(defs!.className).toContain('text-muted');
    expect(document.querySelector('.bg-accent')).toBeNull();
  });

  it('keeps the counter visible inside the pill, quiet, and hides it at 0 (Inbox badge, D62)', () => {
    const { rerender } = render(
      <NavTabs
        label="Dashboard"
        value="overview"
        items={[
          { id: 'overview', label: 'Overview', to: '/dashboard' },
          { id: 'inbox', label: 'Inbox', to: '/dashboard', search: { tab: 'inbox' }, count: 120 },
        ]}
      />,
    );
    const inbox = screen.getByRole('tab', { name: /Inbox/ });
    expect(inbox.textContent).toBe('Inbox99+');
    expect(inbox.querySelector('.bg-accent-soft')).toBeNull();
    rerender(
      <NavTabs
        label="Dashboard"
        value="overview"
        items={[
          { id: 'overview', label: 'Overview', to: '/dashboard' },
          { id: 'inbox', label: 'Inbox', to: '/dashboard', search: { tab: 'inbox' }, count: 0 },
        ]}
      />,
    );
    expect(screen.getByRole('tab', { name: /Inbox/ }).textContent).toBe('Inbox');
  });

  it('renders the in-page pill variant with the same pill', () => {
    render(
      <NavTabs
        variant="pill"
        label="Team"
        value="org"
        items={[
          { id: 'org', label: 'Organization', to: '/settings', search: { tab: 'org' } },
          { id: 'team', label: 'Members', to: '/settings', search: { tab: 'team' } },
        ]}
      />,
    );
    const [org, team] = screen.getAllByRole('tab');
    expect(org!.getAttribute('aria-selected')).toBe('true');
    expect(org!.className).toContain('rounded-full');
    expect(team!.className).toContain('rounded-full');
  });

  it('keeps a tab stop when no tab is the current one', () => {
    render(<NavTabs label="Workflow" value={null} items={items} />);
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  });
});
