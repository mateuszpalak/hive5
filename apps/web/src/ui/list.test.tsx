import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, search: _search, ...rest }: { children: ReactNode; to: string; params?: Record<string, string>; search?: unknown } & Record<string, unknown>) => (
    <a {...rest} href={Object.entries(params ?? {}).reduce((p, [k, v]) => p.replace(`$${k}`, v), to)}>
      {children}
    </a>
  ),
}));

import { ListEmpty, ListGroup, ListRow, SettingRow, SettingsWell } from './List';
import { Tabs } from './Tabs';

afterEach(cleanup);

describe('<ListGroup> / <ListRow> (D69)', () => {
  it('renders one bordered, rounded list with hairlines between rows, no shadow', () => {
    render(
      <ListGroup aria-label="Workflows">
        <ListRow title="Feature delivery" description="Plan, build, review" />
        <ListRow title="Bugfix" />
      </ListGroup>,
    );
    const list = screen.getByRole('list', { name: 'Workflows' });
    expect(list.className).toContain('rounded-xl');
    expect(list.className).toContain('border-line');
    expect(list.className).toContain('divide-line');
    expect(list.className).not.toContain('bg-fill');
    expect(list.className).not.toMatch(/shadow/);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Plan, build, review').className).toContain('text-muted');
  });

  it('puts a muted heading above the group when it has a label', () => {
    render(
      <ListGroup label="Installed">
        <ListRow title="Claude" />
      </ListGroup>,
    );
    expect(screen.getByRole('heading', { name: 'Installed' })).toBeTruthy();
  });

  it('makes the title a real link that covers the row, with actions outside the link', () => {
    render(
      <ListGroup>
        <ListRow to="/workflows/$workflowId" params={{ workflowId: 'w1' }} title="Feature delivery" actions={<button type="button">More</button>} meta={<span>v3</span>} />
      </ListGroup>,
    );
    const link = screen.getByRole('link', { name: 'Feature delivery' });
    expect(link.getAttribute('href')).toBe('/workflows/w1');
    expect(link.className).toContain('after:inset-0');
    expect(link.querySelector('button, a')).toBeNull();
    const more = screen.getByRole('button', { name: 'More' });
    expect(link.contains(more)).toBe(false);
    expect(more.parentElement!.className).toContain('pointer-fine:opacity-0');
    expect(more.parentElement!.className).toContain('group-focus-within/row:opacity-100');
  });

  it('uses a button for a row that opens something in place, and keeps primary actions visible', () => {
    const onClick = vi.fn();
    render(
      <ListGroup>
        <ListRow onClick={onClick} title="Laptop" actionsVisible actions={<button type="button">Run</button>} />
      </ListGroup>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Laptop' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Run' }).parentElement!.className).not.toContain('opacity-0');
  });

  it('gives an icon the 40 px tile and puts the state under the text on a phone when asked (D227)', () => {
    const { container } = render(
      <ListGroup>
        <ListRow leading={<svg />} title="Bug fix" meta={<span>Not run yet</span>} metaBelowOnPhone />
      </ListGroup>,
    );
    const tile = container.querySelector('svg')!.parentElement!;
    expect(tile.className).toContain('size-10');
    expect(tile.className).toContain('has-[>svg]:bg-raised');
    expect(screen.getByText('Not run yet').parentElement!.parentElement!.className).toContain('max-sm:flex-col');
  });

  it('marks the selected row', () => {
    render(
      <ListGroup>
        <ListRow title="One" selected />
      </ListGroup>,
    );
    const row = screen.getByRole('listitem');
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.className).toContain('bg-selected');
  });
});

describe('<ListEmpty> (D69)', () => {
  it('is one sentence and one button in a hairline box (v2 empty pattern)', () => {
    const { container } = render(<ListEmpty action={<button type="button">New automation</button>}>No automations yet.</ListEmpty>);
    const box = container.querySelector('[data-list-empty]')!;
    expect(box.className).toContain('rounded-xl');
    expect(box.className).toContain('border-line');
    expect(screen.getByText('No automations yet.')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});

describe('<ListEmpty title>', () => {
  it('draws the title at 15 px semibold ink above the muted sentence', () => {
    render(
      <ListEmpty title="No tokens yet" icon={<svg />}>
        Create one for a script.
      </ListEmpty>,
    );
    const title = screen.getByText('No tokens yet');
    expect(title.className).toContain('text-[15px]');
    expect(title.className).toContain('font-semibold');
    expect(title.className).toContain('text-ink');
    expect(screen.getByText('Create one for a script.').className).toContain('text-muted');
  });
});

describe('<Tabs variant="pill">', () => {
  it('uses the same pill as the section tabs', () => {
    render(
      <Tabs
        variant="pill"
        value="all"
        onChange={() => {}}
        items={[
          { id: 'all', label: 'All' },
          { id: 'today', label: 'Today' },
        ]}
      />,
    );
    const [all, today] = screen.getAllByRole('tab');
    expect(all!.className).toContain('rounded-full');
    expect(all!.querySelector('[data-selection-mark]')!.className).toContain('bg-selected');
    expect(today!.className).toContain('rounded-full');
    expect(today!.className).not.toContain('bg-selected');
  });
});

describe('<SettingRow> (D69)', () => {
  it('renders a setting as a list item: the label, a hint that wraps, the control on the right', () => {
    render(
      <ListGroup aria-label="Notifications">
        <SettingRow title="Mentions" description="Someone tagged you in a channel or thread." control={<button type="button">toggle</button>} dimmed />
      </ListGroup>,
    );
    const row = screen.getByRole('listitem');
    expect(row.hasAttribute('data-setting-row')).toBe(true);
    expect(row.className).toContain('opacity-60');
    const hint = screen.getByText('Someone tagged you in a channel or thread.');
    expect(hint.className).not.toContain('truncate');
    expect(row.contains(screen.getByRole('button', { name: 'toggle' }))).toBe(true);
  });

  it('PLQ-945: an inline row keeps its control at the end of the line at every width', () => {
    render(
      <ListGroup>
        <SettingRow title="Wraps" control={<button type="button">a</button>} />
        <SettingRow inline title="Stays" control={<button type="button">b</button>} />
      </ListGroup>,
    );
    const line = (name: string) => screen.getByRole('button', { name }).parentElement!.parentElement!.className;
    expect(line('a')).toContain('flex-wrap');
    expect(line('b')).not.toContain('flex-wrap');
  });
});

describe('<SettingsWell> (D69, Settings sections)', () => {
  it('puts the fields in the faint well and the actions in its footer row under a hairline', () => {
    render(
      <SettingsWell actionsStart={<span>Unsaved changes</span>} actions={<button type="button">Save</button>}>
        <input aria-label="Name" />
      </SettingsWell>,
    );
    const well = document.querySelector('[data-settings-well]')!;
    expect(well.className).toContain('rounded-xl');
    expect(well.className).toContain('bg-fill');
    const footer = well.querySelector('[data-settings-actions]')!;
    expect(footer.className).toContain('border-t');
    expect(footer.className).toContain('border-border-faint');
    expect(footer.className).toContain('justify-end');
    expect(footer.firstElementChild?.className).toContain('mr-auto');
    expect(footer.textContent).toBe('Unsaved changesSave');
  });

  it('draws no footer row without actions, and is the form with as="form"', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <SettingsWell as="form" onSubmit={onSubmit} aria-label="Profile">
        <input aria-label="Name" />
      </SettingsWell>,
    );
    const form = screen.getByRole('form', { name: 'Profile' });
    expect(form.hasAttribute('data-settings-well')).toBe(true);
    expect(form.querySelector('[data-settings-actions]')).toBeNull();
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
