import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkflowGraph, WorkflowNode } from '@hive/contracts';
import { NodeConfigPanel, approvalLockMessage } from './ConfigPanel';
import { bezierPoint, edgeLabel, graphToFlow, labelPosition, labelSize, layoutEdgeLabels, lockedApprovalIds, nodeSize, rectsOverlap, type HiveFlowNode, type Rect } from './graph-utils';
import type { RunStep, RunView } from './types';

const mutateAsync = vi.fn(async () => ({}));
vi.mock('./api', () => ({ useReviewStep: () => ({ mutateAsync, isPending: false }) }));
const admin = false;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  useSession: () => ({ user: { id: 'u1' }, hasRole: () => admin }),
}));

const { Legend, ReviewBox } = await import('./RunPage');

afterEach(() => {
  cleanup();
  mutateAsync.mockClear();
});

const node = (id: string, kind: WorkflowNode['kind'], x: number, y: number, label = id): WorkflowNode => ({ id, kind, label, position: { x, y }, config: {} });

/** gate with an approve path down and a reject loop back up, plus a condition with two close targets */
const graph: WorkflowGraph = {
  nodes: [
    node('start', 'start', 30, 0),
    node('plan', 'agent', 0, 100),
    node('gate', 'approval', 0, 260),
    node('impl', 'agent', 0, 420),
    node('check', 'condition', 0, 580),
    node('yes', 'action', -140, 720),
    node('no', 'action', 140, 720),
  ],
  edges: [
    { id: 'e1', source: 'start', target: 'plan' },
    { id: 'e2', source: 'plan', target: 'gate' },
    { id: 'approve', source: 'gate', target: 'impl', condition: 'approve' },
    { id: 'reject', source: 'gate', target: 'plan', condition: 'reject' },
    { id: 'yes', source: 'check', target: 'yes', condition: 'true' },
    { id: 'no', source: 'check', target: 'no', condition: 'false' },
    { id: 'e3', source: 'impl', target: 'check' },
  ],
};

function labelRects(withStatus: boolean): Map<string, Rect> {
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  const placements = layoutEdgeLabels(graph, { withStatus });
  const out = new Map<string, Rect>();
  for (const e of graph.edges) {
    const text = edgeLabel(e, kinds.get(e.source));
    if (!text) continue;
    const s = graph.nodes.find((n) => n.id === e.source)!;
    const t = graph.nodes.find((n) => n.id === e.target)!;
    const ss = nodeSize(s.kind, withStatus);
    const ts = nodeSize(t.kind, withStatus);
    const p = labelPosition({ x: s.position.x + ss.w / 2, y: s.position.y + ss.h }, { x: t.position.x + ts.w / 2, y: t.position.y }, placements[e.id]!);
    const size = labelSize(text);
    out.set(e.id, { x: p.x - size.w / 2, y: p.y - size.h / 2, w: size.w, h: size.h });
  }
  return out;
}

describe('live diagram: edge labels', () => {
  it('follows React Flow bezier geometry', () => {
    expect(bezierPoint({ x: 0, y: 0 }, { x: 100, y: 200 }, 0)).toEqual({ x: 0, y: 0 });
    expect(bezierPoint({ x: 0, y: 0 }, { x: 100, y: 200 }, 1)).toEqual({ x: 100, y: 200 });
    expect(bezierPoint({ x: 0, y: 0 }, { x: 100, y: 200 }, 0.5)).toEqual({ x: 50, y: 100 });
  });

  it.each([false, true])('labels never overlap nodes or each other (run view: %s)', (withStatus) => {
    const rects = labelRects(withStatus);
    expect([...rects.keys()].sort()).toEqual(['approve', 'no', 'reject', 'yes']);
    const nodes = graph.nodes.map((n) => ({ x: n.position.x, y: n.position.y, ...nodeSize(n.kind, withStatus) }));
    const list = [...rects.entries()];
    for (const [id, r] of list) {
      for (const n of nodes) expect(rectsOverlap(r, n), `${id} on a node`).toBe(false);
      for (const [other, o] of list) if (other !== id) expect(rectsOverlap(r, o), `${id} × ${other}`).toBe(false);
    }
  });

  it('is deterministic and feeds the custom edge type', () => {
    expect(layoutEdgeLabels(graph)).toEqual(layoutEdgeLabels(graph));
    const flow = graphToFlow(graph);
    const approve = flow.edges.find((e) => e.id === 'approve')!;
    expect(approve).toMatchObject({ type: 'hive', label: 'Zatwierdzono' });
    expect(approve.data?.labelPlacement).toEqual(layoutEdgeLabels(graph)['approve']);
    expect(flow.edges.find((e) => e.id === 'e1')!.label).toBeUndefined();
  });

  it('the legend is a strip with every status, including review', () => {
    render(<Legend />);
    const legend = screen.getByLabelText('Legenda statusów');
    expect(legend.textContent).toContain('Do przeglądu');
    expect(legend.className).not.toMatch(/\babsolute\b/);
  });
});

describe('approval gate lock', () => {
  it('locks saved gates for non-admins only', () => {
    expect([...lockedApprovalIds(graph, false)]).toEqual(['gate']);
    expect(lockedApprovalIds(graph, true).size).toBe(0);
  });

  it('disables the gate form and hides delete when locked', () => {
    const n: HiveFlowNode = { id: 'gate', type: 'hive', position: { x: 0, y: 0 }, data: { kind: 'approval', label: 'Bramka', config: { approvers: 'starter', criteria: 'Testy' } } };
    const onChange = vi.fn();
    render(<NodeConfigPanel node={n} catalog={undefined} nodeIds={['gate']} incomingCount={1} onChange={onChange} onDelete={vi.fn()} onClose={vi.fn()} locked />);
    expect(screen.getByRole('note').textContent).toBe(approvalLockMessage());
    expect((screen.getByLabelText('Zatwierdzający') as HTMLSelectElement).closest('fieldset')!.disabled).toBe(true);
    expect(screen.queryByLabelText('Usuń węzeł')).toBeNull();
    cleanup();
    render(<NodeConfigPanel node={n} catalog={undefined} nodeIds={['gate']} incomingCount={1} onChange={onChange} onDelete={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByLabelText('Usuń węzeł')).toBeTruthy();
  });
});

describe('„Sprawdź ręcznie”', () => {
  const step = {
    id: 's1',
    runId: 'r1',
    nodeId: 'comment',
    nodeKind: 'action',
    status: 'needs_review',
    attempt: 1,
    input: {},
    output: null,
    log: '',
    error: null,
    startedAt: null,
    finishedAt: null,
    meta: {},
    idempotencyKey: 'r1:comment:1',
    review: { reason: 'Serwer został zrestartowany w trakcie akcji github.comment.', requestedAt: '2026-11-26T10:00:00Z' },
  } as RunStep;
  const run = { id: 'r1', startedBy: { kind: 'user', id: 'u1' } } as unknown as RunView;

  it('shows the reason and lets the run starter retry or mark done', async () => {
    render(<ReviewBox runId="r1" nodeId="comment" step={step} run={run} />);
    expect(screen.getByText(/zrestartowany w trakcie akcji/)).toBeTruthy();
    expect(screen.getByText('r1:comment:1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ponów' }));
    expect(mutateAsync).toHaveBeenCalledWith({ nodeId: 'comment', decision: 'retry' });
    fireEvent.change(screen.getByLabelText('Komentarz'), { target: { value: 'Komentarz jest' } });
    fireEvent.click(screen.getByRole('button', { name: 'Oznacz jako wykonane' }));
    expect(mutateAsync).toHaveBeenLastCalledWith({ nodeId: 'comment', decision: 'accept', comment: 'Komentarz jest' });
  });

  it('rejecting needs a reason; other members only see who decides', () => {
    render(<ReviewBox runId="r1" nodeId="comment" step={step} run={run} />);
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć…' }));
    expect((screen.getByRole('button', { name: 'Odrzuć krok' }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    render(<ReviewBox runId="r1" nodeId="comment" step={step} run={{ ...run, startedBy: { kind: 'user', id: 'someone' } } as RunView} />);
    expect(screen.queryByRole('button', { name: 'Ponów' })).toBeNull();
    expect(screen.getByText(/osoba uruchamiająca przebieg albo administrator/)).toBeTruthy();
  });
});
