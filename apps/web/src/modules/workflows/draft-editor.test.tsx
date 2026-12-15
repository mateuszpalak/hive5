import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { WorkflowDraftResponse, WorkflowGraph } from '@hive/contracts';

const env = vi.hoisted(() => ({ hasRole: () => false, navigate: vi.fn(), blocker: { status: 'idle' as 'idle' | 'blocked', proceed: vi.fn(), reset: vi.fn() } }));

vi.mock('@/shell', async () => {
  const i18n = await vi.importActual<object>('@/lib/i18n');
  const apiModule = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...i18n,
    api: apiModule.api,
    ApiError: apiModule.ApiError,
    useServerCapability: () => true,
    usePanelCollapsed: () => [false, () => {}],
    useSession: () => ({ projects: [], project: null, org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: env.hasRole }),
    PublishButton: () => null,
    useBreadcrumbTail: () => {},
    TopBarStatus: () => null,
    TopBarActions: () => null,
    useWsEvent: () => {},
    useWsTopic: () => {},
    useLeaveGuard: () => ({ allowLeave: () => {}, dialog: null }),
  };
});
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => env.navigate,
  useParams: () => ({}),
  useSearch: () => ({}),
  useBlocker: () => env.blocker,
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));

import { WorkflowDraftPage } from './WorkflowEditor';
import { draftStore } from './draft';

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'gate', kind: 'approval', label: 'Approve merge', position: { x: 0, y: 130 }, config: { approvers: ['starter'] } },
    { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 260 }, config: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'gate' },
    { id: 'e2', source: 'gate', target: 'end' },
  ],
};

const draft: WorkflowDraftResponse = {
  definition: { name: 'Bug fix', description: 'Fix bugs', projectId: null, graph },
  summary: 'A bug is fixed and approved.',
  assumptions: [],
  unknowns: [],
  trigger: null,
  issues: [],
  gateChanges: [],
  attempts: 1,
};

const refined: WorkflowDraftResponse = {
  ...draft,
  definition: { ...draft.definition, graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === 'gate' ? { ...n, position: { x: 500, y: 500 }, config: { approvers: ['org_admins'] } } : n)) } },
  summary: 'Admins approve now.',
  gateChanges: [{ nodeId: 'gate', label: 'Approve merge', change: 'changed', fields: ['approvers'] }],
};

type FetchCall = { url: string; method: string; body: unknown };
const savedWorkflow = {
  id: 'wf-9',
  orgId: 'org-1',
  projectId: null,
  slug: 'bug-fix',
  name: 'Bug fix',
  description: '',
  version: 1,
  graph,
  source: 'custom',
  createdBy: null,
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
  sourceRef: null,
  archivedAt: null,
};

let calls: FetchCall[] = [];

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) : undefined };
      calls.push(call);
      if (url === '/api/workflows/catalog') return new Response(JSON.stringify({ agents: [], members: [], actions: [] }));
      if (url === '/api/workflows/validate') return new Response(JSON.stringify({ issues: [] }));
      if (url === '/api/workflows/draft') return new Response(JSON.stringify(refined));
      if (url === '/api/workflows' && call.method === 'POST') return new Response(JSON.stringify({ workflow: savedWorkflow }), { status: 201 });
      return new Response(JSON.stringify({ error: { code: 'not_found', message: 'no' } }), { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  draftStore.set(null);
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkflowDraftPage />
    </QueryClientProvider>,
  );
}

describe('WorkflowDraftPage', () => {
  it('without a draft says so', () => {
    renderPage();
    expect(screen.getByText('Brak szkicu do pokazania')).toBeTruthy();
  });

  it('opens the draft unsaved and saves it only on Save (POST /api/workflows)', async () => {
    draftStore.set({ description: 'Fix bugs, I approve', projectId: null, response: draft });
    renderPage();
    expect(screen.getByText('Niezapisany szkic')).toBeTruthy();
    expect(screen.getByTestId('draft-panel').textContent).toContain('A bug is fixed and approved.');
    expect(screen.queryByRole('button', { name: 'Uruchom' })).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(calls.some((c) => c.url === '/api/workflows' && c.method === 'POST')).toBe(false);
    const save = screen.getByRole('button', { name: 'Zapisz' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save);
    });
    await vi.waitFor(() => expect(env.navigate).toHaveBeenCalledWith({ to: '/workflows/$workflowId', params: { workflowId: 'wf-9' }, replace: true }));
    const created = calls.find((c) => c.url === '/api/workflows' && c.method === 'POST');
    expect(created?.body).toEqual({ name: 'Bug fix', description: 'Fix bugs', projectId: null, graph });
    expect(draftStore.get()).toBeNull();
  });

  it('asks before leaving an unsaved draft', () => {
    env.blocker.status = 'blocked';
    draftStore.set({ description: 'Fix bugs', projectId: null, response: draft });
    renderPage();
    expect(screen.getByText('Opuścić szkic?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wyjdź i odrzuć' }));
    expect(env.blocker.proceed).toHaveBeenCalled();
    expect(draftStore.get()).toBeNull();
    env.blocker.status = 'idle';
  });

  it('refines the draft, marks the changed gate and shows it again before saving', async () => {
    draftStore.set({ description: 'Fix bugs, I approve', projectId: null, response: draft });
    renderPage();
    fireEvent.change(screen.getByLabelText('Co ma się zmienić?'), { target: { value: 'admins approve' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Zastosuj zmianę' }));
    });
    await vi.waitFor(() => expect(screen.getByTestId('draft-panel').textContent).toContain('Admins approve now.'));
    const sent = calls.find((c) => c.url === '/api/workflows/draft');
    expect(sent?.body).toEqual({ description: 'Fix bugs, I approve', projectId: null, previous: { graph }, instruction: 'admins approve' });
    expect(screen.getByTestId('gate-changes').textContent).toContain('Bramka zmieniona');
    expect(screen.getByTestId('node-gate-changed')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    });
    expect(screen.getByText('Zapisać ze zmienionymi bramkami akceptacji?')).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/workflows' && c.method === 'POST')).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Zapisz mimo to' }));
    });
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/workflows' && c.method === 'POST')).toBe(true));
    const created = calls.find((c) => c.url === '/api/workflows' && c.method === 'POST')!.body as { graph: WorkflowGraph };
    const gate = created.graph.nodes.find((n) => n.id === 'gate')!;
    expect(gate.position).toEqual({ x: 0, y: 130 });
    expect(gate.config).toEqual({ approvers: ['org_admins'] });
  });
});
