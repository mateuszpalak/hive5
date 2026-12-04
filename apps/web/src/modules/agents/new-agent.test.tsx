import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentResponseSchema } from '@hive/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { CatalogItemDetail, CatalogItemView } from '@hive/contracts';

/** PLQ-413: "New agent": first step "From a template" / "From scratch"; since U6 the full form behind the dialog. */

const view = (over: Partial<CatalogItemView> = {}): CatalogItemView => ({
  kind: 'agent',
  slug: 'code-reviewer',
  name: 'Code Reviewer',
  description: 'Recenzuje pull requesty.',
  author: 'Hive5',
  icon: '🔍',
  category: 'engineering',
  tags: [],
  latestVersion: '1.0.0',
  versions: ['1.0.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
  ...over,
});

const detail = (over: Partial<CatalogItemDetail> = {}): CatalogItemDetail => ({
  ...view(),
  version: '1.0.0',
  manifest: {
    kind: 'agent',
    slug: 'code-reviewer',
    agent: {
      role: 'Recenzent kodu',
      persona: 'Życzliwy senior.',
      instructionsFile: 'AGENT.md',
      instructions: '# Code Reviewer\nRecenzujesz PR.',
      model: 'opus',
      provider: 'claude',
      permissions: 'full',
      skills: ['review-checklist', 'security-review'],
      apps: ['github'],
      avatar: '🔍',
    },
  },
  sha256: 'x',
  entry: 'AGENT.md',
  content: '# z pliku',
  files: [],
  dependencies: [
    { kind: 'skill', slug: 'review-checklist', range: '^1.0.0', name: 'Review checklist', installedVersion: '1.0.0', available: true },
    { kind: 'skill', slug: 'security-review', range: '^1.0.0', name: 'Security review', installedVersion: null, available: true },
    { kind: 'app', slug: 'github', range: '*', name: 'GitHub', installedVersion: null, available: true },
  ],
  dependents: [],
  changelog: [],
  changelogSinceInstalled: [],
  orgItemId: null,
  ...over,
});

let search: Record<string, string> = {};
let params: Record<string, string> = {};
let admin = false;
const navigate = vi.fn();
const post = vi.fn();
const get = vi.fn(async (url: string): Promise<unknown> => {
  if (url === '/api/marketplace/items') return { items: [view(), view({ slug: 'qa-tester', name: 'QA Tester', icon: '🧪', description: 'Testuje.' })] };
  if (url === '/api/marketplace/items/agent/code-reviewer') return { item: detail() };
  if (url === '/api/marketplace/items/agent/qa-tester')
    return { item: detail({ ...view({ slug: 'qa-tester', name: 'QA Tester' }), manifest: { agent: { role: 'Tester', skills: [], apps: [], permissions: 'ask_first' } }, dependencies: [] }) };
  if (url === '/api/agents') return { agents: [] };
  if (url === '/api/agents/options') {
    return {
      providers: [
        {
          id: 'claude',
          name: 'Claude',
          available: true,
          models: [
            { id: 'sonnet', label: 'Sonnet' },
            { id: 'opus', label: 'Opus' },
          ],
        },
      ],
      skills: [{ slug: 'review-checklist', name: 'Review checklist', description: '', icon: null, installed: true, version: '1.0.0' }],
      apps: [],
    };
  }
  if (url === '/api/runners/devices') return { devices: [] };
  if (url === '/api/agents/a1') return { agent: { id: 'a1', name: 'Ada', avatar: '🤖', role: 'Recenzent', ownerId: 'u1', authorId: 'u1', status: 'idle' } };
  throw new Error(`unexpected GET ${url}`);
});

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
  useParams: () => params,
  Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/catalog-keys')>('@/lib/catalog-keys')),
  useCatalogItems: (kind?: string) =>
    useQuery({ queryKey: ['marketplace', 'o1', 'items', kind ?? 'all', ''], queryFn: () => get('/api/marketplace/items').then((r) => (r as { items: unknown }).items) }),
  useCatalogItem: (kind: string, slug: string) =>
    useQuery({ queryKey: ['marketplace', 'o1', 'item', kind, slug, 'latest'], queryFn: () => get(`/api/marketplace/items/${kind}/${slug}`).then((r) => (r as { item: unknown }).item) }),

  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, projects: [], project: null, hasRole: () => admin }),
  coreKeys: { members: (id: string) => ['core', 'members', id] },
  // PLQ-433: the "Plan first" switch asks the server contract
  useServerCapability: () => true,
  // PLQ-556: the "No sandbox" warning is covered in run-where.test.tsx
  ServerSandboxWarning: () => null,
  // PLQ-575: the transitional server mode is off (the default); the server is not offered
  useServerAgents: () => false,
  api: { get: (url: string) => get(url), post: (...args: unknown[]) => post(...args) },
  useLeaveGuard: () => ({ allowLeave: () => {}, dialog: null }),
}));

const { NewAgentPage } = await import('./NewAgentPage');
const { AgentEditorPage } = await import('./AgentForm');
const { missingDependencies, newAgentStep, previousSearch, searchFor, validateNewAgentSearch, valuesFromTemplate } = await import('./new-agent');

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NewAgentPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  search = {};
  params = {};
  admin = false;
  navigate.mockReset();
  post.mockReset();
});
afterEach(cleanup);

describe('step logic', () => {
  it('reads the step from the URL', () => {
    expect(newAgentStep({})).toBe('choose');
    expect(newAgentStep({ start: 'template' })).toBe('gallery');
    expect(newAgentStep({ start: 'template', template: 'qa-tester' })).toBe('template');
    expect(newAgentStep({ start: 'blank' })).toBe('blank');
  });

  it('validates search params', () => {
    expect(validateNewAgentSearch({})).toEqual({});
    expect(validateNewAgentSearch({ start: 'blank' })).toEqual({ start: 'blank' });
    expect(validateNewAgentSearch({ start: 'nope' })).toEqual({});
    expect(validateNewAgentSearch({ template: 'code-reviewer' })).toEqual({ start: 'template', template: 'code-reviewer' });
    expect(validateNewAgentSearch({ start: 'blank', template: '../etc' })).toEqual({ start: 'blank' });
  });

  it('goes back one step at a time', () => {
    expect(previousSearch('choose')).toBeNull();
    expect(previousSearch('gallery')).toEqual({});
    expect(previousSearch('blank')).toEqual({});
    expect(previousSearch('template')).toEqual({ start: 'template' });
    expect(searchFor('template', 'x')).toEqual({ start: 'template', template: 'x' });
    expect(searchFor('gallery')).toEqual({ start: 'template' });
    expect(searchFor('blank')).toEqual({ start: 'blank' });
  });

  it('pre-fills the form from a template manifest', () => {
    const v = valuesFromTemplate(detail());
    expect(v).toMatchObject({
      name: 'Code Reviewer',
      avatar: '🔍',
      role: 'Recenzent kodu',
      description: 'Recenzuje pull requesty.',
      persona: 'Życzliwy senior.',
      instructions: '# Code Reviewer\nRecenzujesz PR.',
      model: 'opus',
      provider: 'claude',
      permissions: 'full',
      skills: ['review-checklist', 'security-review'],
      apps: ['github'],
      runnerTarget: 'my-device',
    });
    // instructions fall back to the entry file; unknown permissions keep the safe default
    const bare = valuesFromTemplate(detail({ manifest: { agent: { permissions: 'root' } } }));
    expect(bare).toMatchObject({ instructions: '# z pliku', permissions: 'ask_first', model: 'sonnet', skills: [], role: '' });
  });

  it('lists only dependencies that can still be installed', () => {
    const deps = detail().dependencies;
    expect(missingDependencies(deps).map((d) => d.slug)).toEqual(['security-review', 'github']);
    expect(missingDependencies([{ ...deps[1]!, available: false }])).toEqual([]);
  });
});

describe('NewAgentPage (full form, „Wszystkie ustawienia”)', () => {
  it('asks first: from a template or from scratch', async () => {
    renderPage();
    const group = screen.getByRole('group', { name: 'Jak chcesz zacząć?' });
    expect(within(group).getAllByRole('button')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Wstecz/ })).toBeNull();
    expect(await screen.findByText('2 szablony w katalogu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Z szablonu/ }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { start: 'template', full: true } });
    fireEvent.click(screen.getByRole('button', { name: /Od zera/ }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { start: 'blank', full: true } });
  });

  it('template path: gallery shows templates with what they need, links to Marketplace', async () => {
    search = { start: 'template' };
    renderPage();
    const list = await screen.findByRole('list', { name: 'Szablony agentów' });
    expect(within(list).getByText('Code Reviewer')).toBeTruthy();
    expect(await within(list).findByText('Recenzent kodu')).toBeTruthy();
    expect(await within(list).findByText('2 skille')).toBeTruthy();
    expect(within(list).getByText('github')).toBeTruthy();
    expect(within(list).getByText('2 elementy do instalacji')).toBeTruthy();
    expect(
      screen
        .getByText(/Więcej w Marketplace/)
        .closest('a')
        ?.getAttribute('href'),
    ).toBe('/marketplace');
    fireEvent.click(within(list).getByText('QA Tester'));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { start: 'template', template: 'qa-tester', full: true } });
    fireEvent.click(screen.getByRole('button', { name: /Wstecz/ }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { full: true } });
  });

  it('template path: review is pre-filled and creates the agent with the template settings', async () => {
    search = { start: 'template', template: 'code-reviewer' };
    post.mockResolvedValue({ agent: { id: 'a1', name: 'Mój Reviewer' } });
    renderPage();
    const name = (await screen.findByLabelText('Nazwa')) as HTMLInputElement;
    expect(name.value).toBe('Code Reviewer');
    expect((screen.getByLabelText('Instrukcje') as HTMLTextAreaElement).value).toContain('Recenzujesz PR.');
    const needs = screen.getByRole('list', { name: 'Wymagane skille i aplikacje' });
    expect(within(needs).getAllByText('Niezainstalowane')).toHaveLength(2);
    expect(screen.getByText(/zainstaluje administrator/)).toBeTruthy();

    fireEvent.change(name, { target: { value: 'Mój Reviewer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz agenta' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    const [url, body] = post.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe('/api/agents');
    expect(body).toMatchObject({ name: 'Mój Reviewer', role: 'Recenzent kodu', model: 'opus', permissions: 'full', skills: ['review-checklist', 'security-review'], apps: ['github'] });
    await waitFor(() => expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/$agentId', params: { agentId: 'a1' } }));

    fireEvent.click(screen.getByRole('button', { name: /Inne szablony/ }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { start: 'template', full: true } });
  });

  it('template path: admins can install missing skills and apps from the review', async () => {
    admin = true;
    search = { start: 'template', template: 'code-reviewer' };
    renderPage();
    const needs = await screen.findByRole('list', { name: 'Wymagane skille i aplikacje' });
    expect(within(needs).getAllByRole('button', { name: 'Zainstaluj' })).toHaveLength(2);
    expect(within(needs).getByText('Zainstalowane')).toBeTruthy();
  });

  it('blank path: the empty form, with a way back', async () => {
    search = { start: 'blank' };
    post.mockResolvedValue({ agent: { id: 'a2', name: 'Nowy' } });
    renderPage();
    const name = screen.getByLabelText('Nazwa') as HTMLInputElement;
    expect(name.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz agenta' }));
    expect(await screen.findByText('Podaj nazwę agenta')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'Nowy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz agenta' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents', expect.objectContaining({ name: 'Nowy', skills: [], apps: [], permissions: 'ask_first' }), agentResponseSchema));
    fireEvent.click(screen.getByRole('button', { name: /Wstecz/ }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/new', search: { full: true } });
  });
});

/** D63: one form pattern. The header holds back / Cancel and the one primary; Delete sits in the "…" menu. */
describe('AgentEditorPage (D63 form header)', () => {
  const renderEditor = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <AgentEditorPage />
      </QueryClientProvider>,
    );
  };

  it('edit: back and Cancel, one Save in the header (off until something changes), Delete only in the "…" menu', async () => {
    params = { agentId: 'a1' };
    renderEditor();
    const name = (await screen.findByLabelText('Nazwa')) as HTMLInputElement;
    expect(name.value).toBe('Ada');
    const header = document.querySelector('[data-form-header]') as HTMLElement;
    expect(within(header).getByRole('button', { name: 'Wstecz' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: 'Anuluj' })).toBeTruthy();
    // exactly one submit for the form, and it is the header's
    const saves = screen.getAllByRole('button', { name: 'Zapisz' });
    expect(saves).toHaveLength(1);
    expect(header.contains(saves[0]!)).toBe(true);
    expect(document.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect((saves[0] as HTMLButtonElement).disabled).toBe(true);
    // Delete is not a button next to Save
    expect(screen.queryByRole('button', { name: /Usuń/ })).toBeNull();
    fireEvent.click(within(header).getByRole('button', { name: 'Więcej akcji' }));
    expect(await screen.findByRole('menuitem', { name: /Usuń/ })).toBeTruthy();

    fireEvent.change(name, { target: { value: 'Ada 2' } });
    expect((screen.getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(header).getByRole('button', { name: 'Anuluj' }));
    expect(navigate).toHaveBeenLastCalledWith({ to: '/agents/$agentId', params: { agentId: 'a1' } });
  });

  it('new: one "Create the agent" in the header, no second button under the form', async () => {
    renderEditor();
    await screen.findByLabelText('Nazwa');
    const creates = screen.getAllByRole('button', { name: 'Utwórz agenta' });
    expect(creates).toHaveLength(1);
    expect((document.querySelector('[data-form-header]') as HTMLElement).contains(creates[0]!)).toBe(true);
    expect(document.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Więcej akcji' })).toBeNull();
  });
});
