import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { WorkflowDraftResponse, WorkflowGraph } from '@hive/contracts';

const env = vi.hoisted(() => ({ capability: true as boolean | null, navigate: vi.fn() }));

vi.mock('@/shell', async () => {
  const i18n = await vi.importActual<object>('@/lib/i18n');
  const apiModule = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...i18n,
    api: apiModule.api,
    ApiError: apiModule.ApiError,
    useServerCapability: () => env.capability,
    useSession: () => ({ projects: [{ id: '00000000-0000-4000-8000-0000000000a1', name: 'Hive' }], project: null }),
  };
});
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => env.navigate,
  Link: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <a href="#settings" onClick={onClick}>
      {children}
    </a>
  ),
}));

import { DescribeWorkflowButton, DescribeWorkflowDialog } from './DescribeWorkflowDialog';
import { DraftPanel, type DraftView } from './DraftPanel';
import { draftStore, keepNodePositions, mergeGateChanges } from './draft';

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
    { id: 'fix', kind: 'agent', label: 'Fix', position: { x: 0, y: 130 }, config: {} },
    { id: 'gate', kind: 'approval', label: 'Approve merge', position: { x: 0, y: 260 }, config: { approvers: ['starter'] } },
    { id: 'end', kind: 'end', label: 'End', position: { x: 0, y: 390 }, config: {} },
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'fix' },
    { id: 'e2', source: 'fix', target: 'gate' },
    { id: 'e3', source: 'gate', target: 'end' },
  ],
};

const draft: WorkflowDraftResponse = {
  definition: { name: 'Bug fix', description: 'Fix bugs', projectId: null, graph },
  summary: 'A bug is fixed and approved.',
  assumptions: ['The workflow author approves'],
  unknowns: ['No agent called triager'],
  trigger: { kind: 'event', detail: 'a new bug in the project' },
  issues: [],
  gateChanges: [],
  attempts: 1,
};

type FetchCall = { url: string; init: RequestInit };
let calls: FetchCall[] = [];

function stubFetch(answer: (call: FetchCall) => Promise<Response> | Response) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit) => {
      const call = { url, init };
      calls.push(call);
      return Promise.resolve(answer(call));
    }),
  );
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, message: string, details?: unknown) => json({ error: { code, message, ...(details ? { details } : {}) } }, status);

beforeEach(() => {
  env.capability = true;
  draftStore.set(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function describeAndGenerate(text = 'When a bug appears, fix it and I approve') {
  fireEvent.change(screen.getByLabelText('Co ma robić workflow?'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Generuj szkic' }));
}

describe('Describe workflow button', () => {
  it('is hidden without the workflow-draft capability', () => {
    env.capability = false;
    const { container, rerender } = render(<DescribeWorkflowButton />);
    expect(container.textContent).toBe('');
    env.capability = null;
    rerender(<DescribeWorkflowButton />);
    expect(screen.queryByRole('button', { name: /Opisz/ })).toBeNull();
    env.capability = true;
    rerender(<DescribeWorkflowButton />);
    expect(screen.getByRole('button', { name: /Opisz/ })).toBeTruthy();
  });
});

describe('DescribeWorkflowDialog', () => {
  it('generates a draft and opens the editor with it, unsaved (no POST /api/workflows)', async () => {
    stubFetch(() => json(draft));
    const onClose = vi.fn();
    render(<DescribeWorkflowDialog open onClose={onClose} />);
    expect(screen.getByLabelText('Co ma robić workflow?').getAttribute('maxlength')).toBe('4000');
    describeAndGenerate();
    await vi.waitFor(() => expect(env.navigate).toHaveBeenCalledWith({ to: '/workflows/draft' }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/workflows/draft');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ description: 'When a bug appears, fix it and I approve', projectId: null });
    expect(calls.some((c) => c.url === '/api/workflows' && c.init.method === 'POST')).toBe(false);
    expect(draftStore.get()).toEqual({ description: 'When a bug appears, fix it and I approve', projectId: null, response: draft });
    expect(onClose).toHaveBeenCalled();
  });

  it('says what would allow the draft when no AI account is connected', async () => {
    stubFetch(() => apiError(409, 'payer_no_account', 'You have no connected AI account.'));
    render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Nie masz połączonego konta AI.')).toBeTruthy();
    expect(screen.getByText(/Połącz je w Ustawienia → Konta AI/)).toBeTruthy();
    expect(screen.getByText('Otwórz Konta AI')).toBeTruthy();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(draftStore.get()).toBeNull();
  });

  it('PLQ-571: says to connect a device when none of the person devices is online', async () => {
    stubFetch(() => apiError(409, 'payer_no_device', 'Connect a device first.', { reason: 'no_device' }));
    const view = render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Połącz urządzenie, aby utworzyć szkic workflow.')).toBeTruthy();
    expect(screen.getByText(/dodaj urządzenie w Ustawienia → Urządzenia/)).toBeTruthy();
    expect(screen.getByText('Otwórz Urządzenia')).toBeTruthy();
    expect(screen.queryByText('Otwórz Konta AI')).toBeNull();
    expect(draftStore.get()).toBeNull();
    view.unmount();

    stubFetch(() => apiError(409, 'payer_no_device', 'Update the Hive5 app.', { reason: 'device_outdated' }));
    render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Zaktualizuj aplikację Hive5 na swoim urządzeniu.')).toBeTruthy();
    expect(screen.getByText('Otwórz Urządzenia')).toBeTruthy();
  });

  it('says to wait for the limit, and maps the other error codes', async () => {
    stubFetch(() => apiError(409, 'limit_exhausted', 'limit'));
    const view = render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Limit Twojego konta AI jest wyczerpany.')).toBeTruthy();
    expect(screen.getByText(/Spróbuj ponownie, gdy limit się odnowi/)).toBeTruthy();
    expect(screen.queryByText('Otwórz Konta AI')).toBeNull();
    view.unmount();

    stubFetch(() => apiError(422, 'workflow_draft_failed', 'Could not build a valid workflow draft.', { attempts: 3, errors: ['x'] }));
    const failed = render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Could not build a valid workflow draft.')).toBeTruthy();
    expect(screen.getByText('3 próby. Opisz kroki dokładniej.')).toBeTruthy();
    failed.unmount();

    stubFetch(() => apiError(503, 'provider_unavailable', 'The AI provider did not answer.'));
    render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('The AI provider did not answer.')).toBeTruthy();
    expect(screen.getByText('Spróbuj ponownie za chwilę.')).toBeTruthy();
  });

  it('cancels a running request with its AbortSignal', async () => {
    let signal: AbortSignal | undefined;
    stubFetch(
      (call) =>
        new Promise<Response>((_resolve, reject) => {
          signal = call.init.signal ?? undefined;
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    render(<DescribeWorkflowDialog open onClose={vi.fn()} />);
    describeAndGenerate();
    expect(await screen.findByText('Buduję szkic…')).toBeTruthy();
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Anuluj' }));
    });
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText('Buduję szkic…')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(env.navigate).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Generuj szkic' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('DraftPanel', () => {
  const view: DraftView = { summary: draft.summary, assumptions: draft.assumptions, unknowns: draft.unknowns, trigger: draft.trigger, gateChanges: [] };

  function renderPanel(over: Partial<Parameters<typeof DraftPanel>[0]> = {}) {
    const props = {
      session: { description: 'When a bug appears, fix it and I approve', projectId: null },
      view,
      issues: [],
      nodeLabel: (id: string) => graph.nodes.find((n) => n.id === id)?.label,
      onSelectNode: vi.fn(),
      currentGraph: () => graph,
      onRefined: vi.fn(),
      ...over,
    };
    render(<DraftPanel {...props} />);
    return props;
  }

  it('shows the summary, assumptions, unknowns as warning chips and the trigger as text only', () => {
    renderPanel();
    expect(screen.getByText('A bug is fixed and approved.')).toBeTruthy();
    expect(screen.getByText('The workflow author approves')).toBeTruthy();
    const unclear = screen.getByText('Niejasne');
    expect(unclear.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    expect(screen.getByText('No agent called triager')).toBeTruthy();
    expect(screen.getByText('a new bug in the project')).toBeTruthy();
    expect(screen.getByText(/żadna automatyzacja nie powstaje/)).toBeTruthy();
  });

  it('links an issue to its node', () => {
    const props = renderPanel({ issues: [{ level: 'error', message: 'Choose an agent', nodeId: 'fix' }] });
    fireEvent.click(screen.getByRole('button', { name: /Choose an agent/ }));
    expect(props.onSelectNode).toHaveBeenCalledWith('fix');
  });

  it('shows removed and changed gates', () => {
    renderPanel({
      view: {
        ...view,
        gateChanges: [
          { nodeId: 'gate', label: 'Approve merge', change: 'changed', fields: ['approvers'] },
          { nodeId: 'qa', label: 'QA sign-off', change: 'removed', fields: [] },
        ],
      },
    });
    const list = screen.getByTestId('gate-changes');
    expect(list.textContent).toContain('Bramka zmieniona');
    expect(list.textContent).toContain('Approve merge');
    expect(list.textContent).toContain('Zmienione: approvers');
    expect(list.textContent).toContain('Bramka usunięta');
    expect(list.textContent).toContain('QA sign-off');
    expect(screen.getByText('Zmienione bramki akceptacji')).toBeTruthy();
  });

  it('refines with the description, the current graph as previous and the instruction', async () => {
    const refined = { ...draft, gateChanges: [{ nodeId: 'gate', label: 'Approve merge', change: 'removed' as const, fields: [] }] };
    stubFetch(() => json(refined));
    const props = renderPanel();
    fireEvent.change(screen.getByLabelText('Co ma się zmienić?'), { target: { value: 'add a test step before the review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zastosuj zmianę' }));
    await vi.waitFor(() => expect(props.onRefined).toHaveBeenCalledWith(refined));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/workflows/draft');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      description: 'When a bug appears, fix it and I approve',
      projectId: null,
      previous: { graph },
      instruction: 'add a test step before the review',
    });
  });

  it('shows a refinement error with what would allow it', async () => {
    stubFetch(() => apiError(409, 'limit_exhausted', 'limit'));
    const props = renderPanel();
    fireEvent.change(screen.getByLabelText('Co ma się zmienić?'), { target: { value: 'add tests' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zastosuj zmianę' }));
    expect(await screen.findByText('Limit Twojego konta AI jest wyczerpany.')).toBeTruthy();
    expect(props.onRefined).not.toHaveBeenCalled();
  });
});

describe('draft helpers', () => {
  it('keeps the positions of nodes that stay', () => {
    const next: WorkflowGraph = {
      ...graph,
      nodes: [...graph.nodes.map((n) => ({ ...n, position: { x: 999, y: 999 } })), { id: 'test', kind: 'agent', label: 'Test', position: { x: 5, y: 6 }, config: {} }],
    };
    const shown = graph.nodes.map((n) => ({ id: n.id, position: { x: n.position.x + 40, y: n.position.y } }));
    const kept = keepNodePositions(next, shown);
    expect(kept.nodes.find((n) => n.id === 'fix')!.position).toEqual({ x: 40, y: 130 });
    expect(kept.nodes.find((n) => n.id === 'test')!.position).toEqual({ x: 5, y: 6 });
  });

  it('adds gate changes up over refinements', () => {
    const noGate: WorkflowGraph = { ...graph, nodes: graph.nodes.filter((n) => n.id !== 'gate') };
    const first = mergeGateChanges([], [{ nodeId: 'gate', label: 'Approve merge', change: 'changed', fields: ['approvers'] }], graph);
    expect(first).toEqual([{ nodeId: 'gate', label: 'Approve merge', change: 'changed', fields: ['approvers'] }]);
    const second = mergeGateChanges(first, [{ nodeId: 'gate', label: 'Approve merge', change: 'removed', fields: [] }], noGate);
    expect(second).toEqual([{ nodeId: 'gate', label: 'Approve merge', change: 'removed', fields: ['approvers'] }]);
    // the gate is back in a later draft: still listed, as changed
    expect(mergeGateChanges(second, [], graph)[0]!.change).toBe('changed');
  });
});
