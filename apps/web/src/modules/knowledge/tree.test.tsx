import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { DocFilters, DocSummary, TreeCount } from './types';

const session = vi.hoisted(() => ({ projects: [] as { id: string; name: string }[] }));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, ...rest }: { children: React.ReactNode; to: string; params?: { docId: string } } & Record<string, unknown>) => (
    <a {...rest} href={to.replace('$docId', params?.docId ?? '')}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/shell')), useSession: () => session }));
vi.mock('./api', async () => ({ ...(await vi.importActual<object>('./api')), useTags: () => ({ data: [{ tag: 'atlas', count: 3 }] }) }));

const { DocTree } = await import('./tree');
const { DocRow } = await import('./DocsPage');

const counts: TreeCount[] = [
  { scope: 'org', projectId: null, ownerId: null, type: 'note', count: 2 },
  { scope: 'project', projectId: 'p1', ownerId: null, type: 'adr', count: 1 },
];

const projects = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `Projekt ${i + 1}` }));

function renderTree(filters: DocFilters = {}) {
  const onSelect = vi.fn();
  render(<DocTree counts={counts} filters={filters} onSelect={onSelect} />);
  return onSelect;
}

const filterFold = () => screen.getByRole('button', { name: /^Filtry/ });

afterEach(() => {
  cleanup();
  localStorage.clear();
  session.projects = [];
});

describe('Knowledge places and the filter fold (PLQ-856)', () => {
  it('lists the places in one list and keeps types and tags in a closed fold', () => {
    session.projects = projects(1);
    renderTree();
    const places = within(screen.getByRole('list'))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(places).toEqual(['Wszystkie3', 'Organizacja2', 'Projekt 11', 'Prywatne', 'Pamięć agentów']);
    expect(filterFold().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('#atlas')).toBeNull();
  });

  it('says in the closed header which type and tag are active', () => {
    renderTree({ type: 'note', tag: 'atlas' });
    expect(filterFold().getAttribute('aria-expanded')).toBe('false');
    expect(filterFold().textContent).toContain('#atlas');
    expect(filterFold().textContent).not.toBe('Filtry');
  });

  it('adds a type to the place and the tag, and a second click removes it', () => {
    const onSelect = renderTree({ scope: 'org', tag: 'atlas' });
    fireEvent.click(filterFold());
    const type = within(screen.getByRole('list', { name: 'Typy' })).getByRole('button');
    expect(type.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(type);
    expect(onSelect).toHaveBeenLastCalledWith({ scope: 'org', tag: 'atlas', type: 'note' });
    cleanup();
    const again = renderTree({ scope: 'org', type: 'note' });
    fireEvent.click(filterFold());
    fireEvent.click(within(screen.getByRole('list', { name: 'Typy' })).getByRole('button', { pressed: true }));
    expect(again).toHaveBeenLastCalledWith({ scope: 'org', type: undefined });
  });

  it('cuts a long project list but keeps the open project in it', () => {
    session.projects = projects(9);
    renderTree({ scope: 'project', projectId: 'p9' });
    expect(screen.queryByText('Projekt 7')).toBeNull();
    expect(screen.getByText('Projekt 9').closest('button')?.getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByText('+3 więcej'));
    expect(screen.getByText('Projekt 7')).toBeTruthy();
  });
});

describe('Knowledge rows (PLQ-856)', () => {
  const doc = {
    id: 'd1',
    title: 'Lista wydania',
    type: 'note',
    scope: { kind: 'org' },
    excerpt: 'Zamroź gałąź',
    authorName: 'Ala Nowak',
    source: 'hive',
    version: 7,
    tags: ['atlas'],
    updatedAt: '2026-12-01T00:00:00Z',
  } as unknown as DocSummary;

  it('shows the title, one line of text, the author and the time, and names the type icon', () => {
    render(<DocRow doc={doc} scope="" />);
    expect(screen.getByRole('link', { name: 'Lista wydania' }).getAttribute('href')).toBe('/knowledge/doc/d1');
    expect(screen.getByRole('img').getAttribute('aria-label')).toBeTruthy();
    expect(screen.getByText('Ala Nowak')).toBeTruthy();
    expect(screen.queryByText('v7')).toBeNull();
    expect(screen.queryByText('#atlas')).toBeNull();
  });

  it('names the scope as text when the list mixes scopes', () => {
    render(<DocRow doc={doc} scope="Organizacja" />);
    expect(screen.getByText('Organizacja · Ala Nowak')).toBeTruthy();
  });
});
