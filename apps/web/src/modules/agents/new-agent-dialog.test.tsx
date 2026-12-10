import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

/** U6 + U7: "New agent" in two steps in a dialog; a team template creates several agents the same way. */

const catalog = [
  ['product-discovery', 'Product Discovery', 'Rozpoznaje problem'],
  ['tech-planner', 'Tech Planner', 'Planuje'],
  ['implementer', 'Implementer', 'Implementuje'],
  ['qa-tester', 'QA Tester', 'Testuje'],
  ['code-reviewer', 'Code Reviewer', 'Recenzuje kod'],
] as const;

const view = (slug: string, name: string) => ({
  kind: 'agent',
  slug,
  name,
  description: `${name} opis`,
  author: 'Hive5',
  icon: null,
  category: 'engineering',
  tags: [],
  latestVersion: '1.0.0',
  versions: ['1.0.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
});

const detail = (slug: string, name: string, role: string) => ({
  ...view(slug, name),
  version: '1.0.0',
  manifest: { agent: { role, instructions: `# ${name}`, model: 'opus', permissions: 'ask_first', skills: [], apps: [] } },
  sha256: 'x',
  entry: 'AGENT.md',
  content: '',
  files: [],
  dependencies: slug === 'code-reviewer' ? [{ kind: 'app', slug: 'github', range: '*', name: 'GitHub', installedVersion: null, available: true }] : [],
  dependents: [],
  changelog: [],
  changelogSinceInstalled: [],
  orgItemId: null,
});

/** agents already in the team (GET /api/agents) */
let teamAgents: { id: string; slug: string; name: string; sourceSlug: string | null; source: string; avatar: null; status: string }[] = [];
const teamAgent = (id: string, slug: string, name: string, sourceSlug: string | null, source = 'custom') => ({ id, slug, name, sourceSlug, source, avatar: null, status: 'idle' });

const navigate = vi.fn();
const updateSettings = vi.fn(async () => undefined);
let created = 0;
const post = vi.fn(async (url: string, body: Record<string, unknown>): Promise<unknown> => {
  if (url === '/api/agents') return { agent: { id: `a${++created}`, orgId: 'o1', name: body['name'] } };
  if (url === '/api/chat/dms') return { channel: { id: 'dm1' } };
  throw new Error(`unexpected POST ${url}`);
});
const get = vi.fn(async (url: string): Promise<unknown> => {
  if (url === '/api/marketplace/items') return { items: catalog.map(([s, n]) => view(s, n)) };
  const m = /^\/api\/marketplace\/items\/agent\/(.+)$/.exec(url);
  if (m) {
    const c = catalog.find(([s]) => s === m[1])!;
    return { item: detail(c[0], c[1], c[2]) };
  }
  if (url === '/api/agents') return { agents: teamAgents };
  if (url === '/api/agents/options')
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
      skills: [],
      apps: [],
    };
  throw new Error(`unexpected GET ${url}`);
});

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/catalog-keys')>('@/lib/catalog-keys')),
  useCatalogItems: (kind?: string) =>
    useQuery({ queryKey: ['marketplace', 'o1', 'items', kind ?? 'all', ''], queryFn: () => get('/api/marketplace/items').then((r) => (r as { items: unknown }).items) }),
  useCatalogItem: (kind: string, slug: string) =>
    useQuery({ queryKey: ['marketplace', 'o1', 'item', kind, slug, 'latest'], queryFn: () => get(`/api/marketplace/items/${kind}/${slug}`).then((r) => (r as { item: unknown }).item) }),

  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, projects: [], project: null, settings: { agentSetup: { old: { createdAt: 'x' } } }, updateSettings, hasRole: () => false }),
  api: { get: (url: string) => get(url), post: (url: string, body: Record<string, unknown>) => post(url, body) },
  useServerCapability: () => true,
}));

const { NewAgentDialog } = await import('./NewAgentDialog');

function renderDialog(request: Parameters<typeof NewAgentDialog>[0]['request'], onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <NewAgentDialog request={request} onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(() => {
  created = 0;
  teamAgents = [];
  navigate.mockReset();
  post.mockClear();
  updateSettings.mockClear();
});
afterEach(cleanup);

describe('NewAgentDialog', () => {
  it('step 1: „Od zera” first, then the templates and the team templates', async () => {
    renderDialog({});
    const dialog = screen.getByRole('dialog', { name: 'Nowy agent' });
    const list = within(dialog).getByRole('list', { name: 'Szablony agentów' });
    expect(within(list).getAllByRole('button')[0]?.textContent).toContain('Od zera');
    expect(await within(list).findByText('Code Reviewer')).toBeTruthy();
    expect(await within(dialog).findByText('Zespół produktowy')).toBeTruthy();
  });

  it('step 2 keeps only the essentials, pre-filled from the template; creating opens the DM with a checklist', async () => {
    const onClose = renderDialog({});
    fireEvent.click(await screen.findByText('Code Reviewer'));
    const dialog = await screen.findByRole('dialog', { name: 'Dopasuj: Code Reviewer' });
    expect((within(dialog).getByLabelText('Nazwa') as HTMLInputElement).value).toBe('Code Reviewer');
    expect((within(dialog).getByLabelText('Jednym zdaniem') as HTMLInputElement).value).toBe('Recenzuje kod');
    expect((within(dialog).getByLabelText('Model') as HTMLSelectElement).value).toBe('opus');
    expect(within(dialog).queryByLabelText('Instrukcje')).toBeNull();
    expect(within(dialog).getByText(/GitHub\. Przypomnimy o nich/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Nazwa'), { target: { value: 'Recenzent' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Utwórz i napisz' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm1' } }));
    expect(post).toHaveBeenCalledWith('/api/agents', expect.objectContaining({ name: 'Recenzent', role: 'Recenzuje kod', instructions: '# Code Reviewer', model: 'opus', template: 'code-reviewer' }));
    expect(post.mock.calls[0]![1]).not.toHaveProperty('copy');
    expect(post).toHaveBeenCalledWith('/api/chat/dms', { members: [{ kind: 'agent', id: 'a1' }] });
    const patch = (updateSettings.mock.calls[0] as unknown as [{ agentSetup: Record<string, unknown> }])[0];
    expect(Object.keys(patch.agentSetup)).toEqual(['old', 'a1']);
    expect(onClose).toHaveBeenCalled();
  });

  it('„Od zera”: the name is required; „Wszystkie ustawienia” opens the full form', async () => {
    const onClose = renderDialog({ start: 'blank' });
    const dialog = screen.getByRole('dialog', { name: 'Nowy agent od zera' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Utwórz i napisz' }));
    expect(await within(dialog).findByText('Podaj nazwę agenta')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Losuj' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Wszystkie ustawienia' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/new', search: { start: 'blank', full: true } });
    expect(onClose).toHaveBeenCalled();
  });

  it('team template: creates every ticked member through the same path, then opens the first DM', async () => {
    renderDialog({ team: 'product' });
    const dialog = screen.getByRole('dialog', { name: 'Zespół produktowy' });
    const members = await within(dialog).findByRole('list', { name: 'Agenty w zespole' });
    expect(within(members).getAllByRole('checkbox')).toHaveLength(5);
    fireEvent.click(within(members).getByRole('checkbox', { name: 'Dodaj: QA Tester' }));
    const create = await within(dialog).findByRole('button', { name: 'Utwórz zespół · 4' });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm1' } }));
    const names = post.mock.calls.filter(([u]) => u === '/api/agents').map(([, b]) => b['name']);
    expect(names).toEqual(['Product Discovery', 'Tech Planner', 'Implementer', 'Code Reviewer']);
    expect(post).toHaveBeenCalledWith('/api/chat/dms', { members: [{ kind: 'agent', id: 'a1' }] });
    const patch = (updateSettings.mock.calls[0] as unknown as [{ agentSetup: Record<string, unknown> }])[0];
    expect(Object.keys(patch.agentSetup)).toEqual(['old', 'a1', 'a2', 'a3', 'a4']);
  });

  // PLQ-629: the owner got @code-reviewer-2 and @product-discovery-2 without asking for copies
  it('team template: members the team already has (from the dialog or the marketplace) start unticked; one click creates once', async () => {
    teamAgents = [
      teamAgent('x1', 'code-reviewer', 'Code Reviewer', null),
      teamAgent('x2', 'discovery', 'Discovery', 'product-discovery'),
      teamAgent('x3', 'qa-tester', 'QA Tester', 'qa-tester', 'marketplace'),
    ];
    renderDialog({ team: 'product' });
    const dialog = screen.getByRole('dialog', { name: 'Zespół produktowy' });
    const members = await within(dialog).findByRole('list', { name: 'Agenty w zespole' });
    const create = await within(dialog).findByRole('button', { name: 'Utwórz zespół · 2' });
    for (const name of ['Code Reviewer', 'Product Discovery', 'QA Tester']) expect((within(members).getByRole('checkbox', { name: `Dodaj: ${name}` }) as HTMLInputElement).checked).toBe(false);
    expect(within(members).getAllByText('W zespole')).toHaveLength(3);
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    const bodies = post.mock.calls.filter(([u]) => u === '/api/agents').map(([, b]) => b);
    expect(bodies.map((b) => [b['name'], b['template'], b['copy']])).toEqual([
      ['Tech Planner', 'tech-planner', undefined],
      ['Implementer', 'implementer', undefined],
    ]);
  });

  it('team template: ticking a member the team has again is a deliberate copy', async () => {
    teamAgents = [teamAgent('x1', 'code-reviewer', 'Code Reviewer', 'code-reviewer')];
    renderDialog({ team: 'product' });
    const dialog = screen.getByRole('dialog', { name: 'Zespół produktowy' });
    const members = await within(dialog).findByRole('list', { name: 'Agenty w zespole' });
    await within(dialog).findByRole('button', { name: 'Utwórz zespół · 4' });
    fireEvent.click(within(members).getByRole('checkbox', { name: 'Dodaj: Code Reviewer' }));
    const create = await within(dialog).findByRole('button', { name: 'Utwórz zespół · 5' });
    await waitFor(() => expect((create as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    const reviewer = post.mock.calls.find(([u, b]) => u === '/api/agents' && b['template'] === 'code-reviewer');
    expect(reviewer?.[1]).toMatchObject({ copy: true });
  });

  it('a template the team already has opens that agent; another copy only on request', async () => {
    teamAgents = [teamAgent('x1', 'code-reviewer', 'Code Reviewer', null)];
    const onClose = renderDialog({});
    const list = await screen.findByRole('list', { name: 'Szablony agentów' });
    await waitFor(() => expect(within(list).getAllByText('W zespole')).toHaveLength(1));
    fireEvent.click(within(list).getByText('Code Reviewer'));
    const already = await screen.findByRole('dialog', { name: 'Code Reviewer jest już w zespole' });
    expect(within(already).getByText(/@code-reviewer\./)).toBeTruthy();
    fireEvent.click(within(already).getByRole('button', { name: 'Otwórz: Code Reviewer' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/$agentId', params: { agentId: 'x1' } });
    expect(onClose).toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    cleanup();

    renderDialog({ template: 'code-reviewer' });
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Code Reviewer jest już w zespole' })).getByRole('button', { name: 'Utwórz kolejną kopię' }));
    const customize = await screen.findByRole('dialog', { name: 'Dopasuj: Code Reviewer' });
    fireEvent.click(within(customize).getByRole('button', { name: 'Utwórz i napisz' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents', expect.objectContaining({ name: 'Code Reviewer', template: 'code-reviewer', copy: true })));
  });
});
