import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChannelTemplateView } from '@hive/contracts';

const template = (over: Partial<ChannelTemplateView> = {}): ChannelTemplateView => ({
  slug: 'incident',
  name: 'Incydent',
  description: 'Kanał awarii',
  icon: '🚨',
  source: 'builtin',
  latestVersion: '1.0.0',
  installedVersion: '1.0.0',
  enabled: true,
  type: 'incident',
  visibility: 'public',
  namePattern: 'inc-{{date}}-{{name}}',
  topic: '{{severity}}: {{name}}',
  ttlDays: 7,
  variables: [
    { key: 'name', label: 'Czego dotyczy incydent?', required: true, builtin: false },
    { key: 'severity', label: 'Ważność', required: true, default: 'SEV-2', builtin: false },
  ],
  canvas: { title: 'Incydent: {{name}}', body: '# {{name}}' },
  agents: [{ slug: 'bug-triager', name: 'Bug Triager' }],
  workflows: [{ slug: 'bugfix-sentry', name: 'Bugfix z Sentry' }],
  automations: [],
  ...over,
});

let templates: ChannelTemplateView[] = [];
let admin = false;
const post = vi.fn();
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate, useSearch: () => ({}), Link: ({ children }: { children: unknown }) => children }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-debounced')),
  ...(await vi.importActual<typeof import('@/lib/catalog-keys')>('@/lib/catalog-keys')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, projects: [{ id: 'p1', name: 'Sklep' }], project: null, hasRole: () => admin }),
  useWsEvent: () => {},
  useFeature: () => true,
  useFeatureState: () => ({ id: 'channel-canvas', orgEnabled: true, userEnabled: true, enabled: true }),
  api: {
    get: vi.fn(async (url: string) => {
      if (url === '/api/marketplace/channel-templates') return { templates };
      throw new Error(`unexpected GET ${url}`);
    }),
    post: (...args: unknown[]) => post(...args),
  },
}));

const { NewChannelFromTemplate, initialValues, missingRequired, ttlLabel } = await import('./NewChannelFromTemplate');
const { pinHref } = await import('./ChannelPins');

describe('template helpers', () => {
  it('labels the TTL', () => {
    expect(ttlLabel(null)).toBe('Stały');
    expect(ttlLabel(1)).toBe('Tymczasowy · 1 dzień');
    expect(ttlLabel(7)).toBe('Tymczasowy · 7 dni');
  });

  it('treats defaults as values of required variables', () => {
    const t = template();
    expect(initialValues(t)).toEqual({ name: '', severity: '' });
    expect(missingRequired(t, initialValues(t))).toEqual(['name']);
    expect(missingRequired(t, { name: 'Awaria', severity: '' })).toEqual([]);
  });

  it('links pins to the item or, when unavailable, to the marketplace', () => {
    const pin = { id: 'x', channelId: 'c', kind: 'workflow' as const, slug: 'fix', refId: 'w1', label: 'Poprawka', position: 0 };
    expect(pinHref(pin)).toEqual({ to: '/workflows/$workflowId', params: { workflowId: 'w1' } });
    expect(pinHref({ ...pin, kind: 'automation', refId: 'a1' })).toEqual({ to: '/automations/$automationId', params: { automationId: 'a1' } });
    expect(pinHref({ ...pin, refId: null })).toEqual({ to: '/marketplace/item/$kind/$slug', params: { kind: 'workflow', slug: 'fix' } });
  });
});

describe('NewChannelFromTemplate', () => {
  const renderFlow = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <NewChannelFromTemplate />
      </QueryClientProvider>,
    );
  };

  beforeEach(() => {
    templates = [template(), template({ slug: 'sprint', name: 'Sprint', type: 'sprint', description: 'Plan sprintu', installedVersion: null, ttlDays: null, agents: [], workflows: [] })];
    admin = false;
    post.mockReset();
    navigate.mockReset();
    post.mockImplementation(async (url: string, body: { variables: Record<string, string> }) => {
      if (url.endsWith('/preview'))
        return { preview: { channelName: `inc-2026-11-26-${(body.variables['name'] ?? '').toLowerCase()}`, topic: 'SEV-2', canvas: { title: 'T', body: '# Podgląd' }, missing: [] } };
      return { channel: { id: 'ch9', name: 'inc-2026-11-26-awaria' }, canvas: null, pins: [], agents: [], ttlDays: 7, warnings: [] };
    });
  });
  afterEach(cleanup);

  it('lists templates; members pick a template that is not installed yet, it installs on creation (D74)', async () => {
    renderFlow();
    const inc = await screen.findByRole('button', { name: /Incydent/ });
    expect(inc.textContent).toContain('Tymczasowy · 7 dni');
    expect(inc.textContent).toContain('Bug Triager');
    const sprint = screen.getByRole('button', { name: /Sprint/ }) as HTMLButtonElement;
    expect(sprint.disabled).toBe(false);
    expect(sprint.textContent).toContain('Zainstaluje się przy tworzeniu');
    expect(screen.queryByText(/administrator/)).toBeNull();
  });

  it('nobody picks a template the organization turned off', async () => {
    admin = true;
    templates = [template({ enabled: false })];
    renderFlow();
    expect(((await screen.findByRole('button', { name: /Incydent/ })) as HTMLButtonElement).disabled).toBe(true);
  });

  it('fills the variables, previews the name and creates the channel', async () => {
    renderFlow();
    fireEvent.click(await screen.findByRole('button', { name: /Incydent/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz kanał' }));
    expect(await screen.findByText('To pole jest wymagane')).toBeTruthy();
    expect(post).not.toHaveBeenCalledWith('/api/marketplace/channels/from-template', expect.anything(), expect.anything());

    fireEvent.change(screen.getByLabelText('Czego dotyczy incydent? *'), { target: { value: 'Awaria' } });
    await waitFor(() => expect((screen.getByLabelText('Nazwa kanału') as HTMLInputElement).value).toBe('inc-2026-11-26-awaria'));
    expect(screen.getByText(/Agenty w kanale: Bug Triager/)).toBeTruthy();
    expect(screen.getByText(/Przypięte: Bugfix z Sentry/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Projekt'), { target: { value: 'p1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz kanał' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/marketplace/channels/from-template',
        expect.objectContaining({ slug: 'incident', projectId: 'p1', variables: { name: 'Awaria' }, timeZone: expect.any(String) }),
        expect.anything(),
      ),
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'ch9' } }));
  });

  it('sends an edited channel name', async () => {
    renderFlow();
    fireEvent.click(await screen.findByRole('button', { name: /Incydent/ }));
    fireEvent.change(screen.getByLabelText('Czego dotyczy incydent? *'), { target: { value: 'Awaria' } });
    fireEvent.change(screen.getByLabelText('Nazwa kanału'), { target: { value: 'moj-kanal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz kanał' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/marketplace/channels/from-template', expect.objectContaining({ name: 'moj-kanal' }), expect.anything()));
  });
});

describe('org channel-template editor', async () => {
  const { formatVariableLines, initialEditorState, parseVariableLines, toInput, validateEditor } = await import('../OrgItemEditor');

  it('parses and formats variable lines', () => {
    const { variables, invalid } = parseVariableLines('team: Zespół *\nsprint: Sprint = bieżący\n\n zły wiersz \nx:  *');
    expect(variables).toEqual([
      { key: 'team', label: 'Zespół', required: true },
      { key: 'sprint', label: 'Sprint', required: false, default: 'bieżący' },
    ]);
    expect(invalid).toEqual([4, 5]);
    expect(formatVariableLines(variables)).toBe('team: Zespół *\nsprint: Sprint = bieżący');
  });

  it('validates and builds the channelTemplate input', () => {
    const s = initialEditorState('channel-template');
    expect(s.content).toContain('{{name}}');
    const filled = { ...s, name: 'Retro', tpl: { ...s.tpl, namePattern: 'retro-{{name}}', ttlDays: '3', agents: 'tech-planner, qa-tester', variables: 'team: Zespół *' } };
    expect(validateEditor('channel-template', filled)).toEqual({});
    expect(validateEditor('channel-template', { ...filled, content: '' })).toEqual({});
    expect(validateEditor('channel-template', { ...filled, tpl: { ...filled.tpl, ttlDays: '0', namePattern: ' ' } })).toMatchObject({
      'tpl.ttlDays': expect.any(String),
      'tpl.namePattern': expect.any(String),
    });
    expect(toInput('channel-template', filled).channelTemplate).toEqual({
      type: 'custom',
      visibility: 'public',
      namePattern: 'retro-{{name}}',
      topic: '',
      variables: [{ key: 'team', label: 'Zespół', required: true }],
      agents: ['tech-planner', 'qa-tester'],
      workflows: [],
      automations: [],
      ttlDays: 3,
      canvasTitle: '{{name}}',
    });
  });
});
