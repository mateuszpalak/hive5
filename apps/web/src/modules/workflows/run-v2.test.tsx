import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { NodeProps } from '@xyflow/react';
import type { FlowNodeData, HiveFlowNode } from './graph-utils';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  useSession: () => ({ user: { id: 'u1' }, hasRole: () => false }),
}));

const { FlowNode } = await import('./FlowNode');
const { GateActions } = await import('./run/gate-actions');

afterEach(cleanup);

function renderNode(data: FlowNodeData, selected = false) {
  const props = { id: data.label, data, selected, type: 'hive' } as unknown as NodeProps<HiveFlowNode>;
  return render(
    <ReactFlowProvider>
      <FlowNode {...props} />
    </ReactFlowProvider>,
  );
}

describe('run graph node (v2, D113)', () => {
  it('puts the honey halo only on the gate waiting for you and says so in words', () => {
    const { container } = renderNode({ kind: 'approval', label: 'Deploy approval', config: {}, status: 'blocked', waitingForYou: true });
    const card = container.querySelector('[data-status="blocked"]')!;
    expect(card.className).toContain('shadow-ring-honey');
    expect(card.getAttribute('data-waiting-for-you')).toBe('true');
    expect(screen.getByTestId('node-status').textContent).toContain('czeka na ciebie');
  });

  it('keeps every other node neutral: state is a dot and a word, never a coloured edge', () => {
    const { container } = renderNode({ kind: 'agent', label: 'Build', config: {}, status: 'failed' });
    const card = container.querySelector('[data-status="failed"]')!;
    expect(card.className).toContain('border-line-strong');
    expect(card.className).not.toMatch(/border-danger|ring-honey/);
    expect(screen.getByTestId('node-status').textContent).toContain('Błąd');
  });

  it('shows a configuration problem as a line of text in the editor', () => {
    renderNode({ kind: 'agent', label: 'Fix', config: {}, issues: [{ level: 'warning', message: 'Connect a step here' }] });
    expect(screen.getByText('Connect a step here')).toBeTruthy();
  });
});

describe('gate actions (D17)', () => {
  it('approving is a hold, rejecting asks for a reason', () => {
    render(<GateActions blockReason={null} note={null} pending={false} onSubmit={vi.fn(async () => true)} />);
    expect(screen.getByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Odrzuć…/ })).toBeTruthy();
  });

  it('blocks the hold while a requirement is missing and says why', () => {
    render(<GateActions blockReason="Brakuje artefaktów: plan" note={null} pending={false} onSubmit={vi.fn(async () => true)} />);
    expect((screen.getByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Brakuje artefaktów: plan')).toBeTruthy();
  });
});
