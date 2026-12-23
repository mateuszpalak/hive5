import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { GateRequirementState } from '@hive/contracts';

let gates: unknown[] = [];
let pending: { runId: string; nodeId: string }[] = [];
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: gates }), useQueryClient: () => ({}) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, search }: { children: ReactNode; params: { runId: string }; search: { gate: string } }) => <a href={`/workflows/runs/${params.runId}?gate=${search.gate}`}>{children}</a>,
}));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: {}, useSession: () => ({ org: { id: 'o' } }), useWsEvent: () => undefined }));
vi.mock('./api', () => ({ usePendingApprovals: () => ({ data: pending }) }));

const { TaskGateRules } = await import('./TaskGateRules');

const gate = (last: GateRequirementState) => ({
  runId: 'r1',
  nodeId: 'n1',
  title: 'Akceptacja wymagań',
  workflowName: 'Dostarczenie funkcji',
  card: {
    satisfied: false,
    evaluatedAt: '',
    countedApproverIds: [],
    requirements: [
      { id: 'a', kind: 'artifact', label: 'Artefakt: prd', source: 'workflow', state: 'met' },
      { id: 'b', kind: 'no_agent_substitute', label: 'Bez agenta', source: 'org', state: 'met' },
      { id: 'c', kind: 'min_approvals', label: 'Akceptacja osoby', source: 'workflow', state: last },
    ],
  },
});

const show = () => render(<TaskGateRules taskId="t1" projectId="p1" />);

afterEach(cleanup);

describe('TaskGateRules', () => {
  it('sums the gate up in one line, links to the run and unfolds the rules on click', () => {
    gates = [gate('pending')];
    pending = [{ runId: 'r1', nodeId: 'n1' }];
    show();
    expect(screen.getByText('2 z 3 wymagań spełnione')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Otwórz i zdecyduj' }).getAttribute('href')).toBe('/workflows/runs/r1?gate=n1');
    expect(screen.queryByText('Akceptacja osoby')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Akceptacja wymagań/ }));
    expect(screen.getByText('Akceptacja osoby')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Zatwierdź|Odrzuć/ })).toBeNull();
  });

  it('starts unfolded when a requirement failed and does not ask someone else to decide', () => {
    gates = [gate('failed')];
    pending = [];
    show();
    expect(screen.getByText('Akceptacja osoby')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Otwórz przebieg' })).toBeTruthy();
  });
});
