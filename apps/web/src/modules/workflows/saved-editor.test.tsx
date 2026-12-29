import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const env = vi.hoisted(() => ({
  session: { projects: [], project: null, org: { id: 'org-1' }, user: { id: 'u1' }, hasRole: () => false },
  guardDirty: [] as boolean[],
  blocker: { status: 'idle' as const, proceed: () => {}, reset: () => {} },
}));

vi.mock('@/shell', async () => {
  const shell = await vi.importActual<object>('@/shell');
  return {
    ...shell,
    usePanelCollapsed: () => [false, () => {}],
    useSession: () => env.session,
    PublishButton: () => null,
    useWsEvent: () => {},
    useWsTopic: () => {},
    useLeaveGuard: (dirty: boolean) => {
      env.guardDirty.push(dirty);
      return { allowLeave: () => {}, dialog: null };
    },
  };
});
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ workflowId: 'wf-1' }),
  useSearch: () => ({}),
  useBlocker: () => env.blocker,
  Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a>,
}));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));

import { registerTopBarSlot } from '@/app/top-bar-slots';
import { WorkflowEditorPage } from './WorkflowEditor';

const storedGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', config: {}, position: { x: 0, y: 0 } },
    { id: 'gate', kind: 'approval', label: 'Approve', config: { mode: 'any', criteria: 'ok', approvers: ['u1'] }, position: { x: 0, y: 130.4 } },
    { id: 'end', kind: 'end', label: 'End', config: {}, position: { x: 0, y: 260 } },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'gate' },
    { id: 'e2', label: 'yes', source: 'gate', target: 'end', condition: 'approved' },
  ],
};

const detail = {
  workflow: {
    id: 'wf-1',
    orgId: 'org-1',
    projectId: null,
    slug: 'release',
    name: 'Release',
    description: '',
    version: 3,
    graph: storedGraph,
    source: 'custom',
    createdBy: 'u1',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
    sourceRef: null,
    archivedAt: null,
  },
  versions: [{ version: 3, name: 'Release', note: '', createdBy: 'u1', createdAt: '2026-12-10T10:00:00.000Z' }],
  issues: [],
};

type FetchCall = { url: string; method: string };
let calls: FetchCall[] = [];

beforeEach(() => {
  calls = [];
  env.guardDirty = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method ?? 'GET' });
      if (url === '/api/workflows/wf-1') return new Response(JSON.stringify(detail));
      if (url === '/api/workflows/catalog') return new Response(JSON.stringify({ agents: [], members: [], actions: [] }));
      if (url === '/api/workflows/validate') return new Response(JSON.stringify({ issues: [] }));
      return new Response(JSON.stringify({ error: { code: 'not_found', message: 'no' } }), { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('WorkflowEditorPage on a saved workflow (PLQ-675)', () => {
  it('opening a stored workflow without edits saves nothing and has nothing to confirm on leave', async () => {
    const addListener = vi.spyOn(window, 'addEventListener');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WorkflowEditorPage />
      </QueryClientProvider>,
    );
    const save = (await screen.findByRole('button', { name: 'Zapisz' })) as HTMLButtonElement;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(save.disabled).toBe(true);
    expect(env.guardDirty.length).toBeGreaterThan(0);
    expect(env.guardDirty.every((d) => !d)).toBe(true);
    expect(addListener.mock.calls.some(([type]) => type === 'beforeunload')).toBe(false);
    await act(async () => {
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    });
    expect(calls.some((c) => c.method !== 'GET' && c.url.startsWith('/api/workflows/wf-1'))).toBe(false);
  });

  it('puts the more actions menu in the top bar and keeps a phone copy in the page toolbar (PLQ-796)', async () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    const register = registerTopBarSlot('actions');
    register(slot);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WorkflowEditorPage />
      </QueryClientProvider>,
    );
    const menus = await screen.findAllByRole('button', { name: 'Więcej akcji' });
    expect(menus).toHaveLength(2);
    expect(menus.filter((m) => slot.contains(m))).toHaveLength(1);
    const pageCopy = menus.find((m) => !slot.contains(m));
    expect(pageCopy?.closest('[data-editor-toolbar]')).not.toBeNull();
    expect(pageCopy?.parentElement?.className).toContain('md:hidden');
    act(() => register(null));
    slot.remove();
  });

  it('keeps versions and publishing in the "…" menu, and restores an earlier version from a list (PLQ-960)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <WorkflowEditorPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Więcej akcji' }));
    expect(screen.queryByRole('button', { name: 'Wersje' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Opublikuj…' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Wersje/ }));
    expect(screen.getByRole('dialog', { name: 'Wersje' }).textContent).toContain('Bieżąca');
    fireEvent.click(screen.getByRole('button', { name: 'Przywróć wersję 3' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/workflows/wf-1/versions/3')).toBe(true));
  });
});
