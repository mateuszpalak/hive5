import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';
import type { WorkflowListItem } from './types';

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>, useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u1' }, hasRole: () => false, project: null }),
  formatDateParts: () => '',
  formatRelative: () => '',
  formatTime: () => '',
}));
vi.mock('./api', () => ({ useDeleteWorkflow: () => ({}), useDuplicateWorkflow: () => ({}), useTemplates: () => ({ data: [] }), useCreateWorkflow: () => ({}), requestWorkflowDraft: vi.fn() }));

const { kindCounts, WorkflowRow } = await import('./WorkflowRow');
const { NewWorkflowDialog } = await import('./NewWorkflowDialog');

const graph = {
  nodes: [{ kind: 'start' }, { kind: 'agent' }, { kind: 'approval' }, { kind: 'agent' }, { kind: 'end' }],
  edges: [],
} as unknown as WorkflowListItem['graph'];

const workflow = (active: number) =>
  ({
    id: 'w1',
    name: 'Delivery',
    description: 'From idea to PR',
    version: 3,
    source: 'marketplace',
    createdBy: 'u2',
    graph,
    stats: { total: 4, active, lastRunAt: null },
  }) as unknown as WorkflowListItem;

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('workflow row', () => {
  it('counts steps by kind without start and end', () => {
    expect(kindCounts({ graph })).toEqual([
      ['agent', 2],
      ['approval', 1],
    ]);
  });

  it('keeps version, source and step counts out of the row, one click away in the menu', () => {
    setLocalePreference('en');
    const { container } = render(<WorkflowRow workflow={workflow(0)} onRun={vi.fn()} />);
    expect(container.textContent).not.toMatch(/v3|Marketplace|Approval gate/);
    expect(container.querySelector('[data-tone]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByText('v3 · Marketplace · 4 runs')).toBeTruthy();
    expect(screen.getByText('Approval gate: 1')).toBeTruthy();
  });

  it('shows one state chip: waiting for a decision wins over active', () => {
    setLocalePreference('en');
    const { container, rerender } = render(<WorkflowRow workflow={workflow(1)} onRun={vi.fn()} />);
    expect(container.querySelector('[data-tone]')?.textContent).toContain('1 active');
    rerender(<WorkflowRow workflow={workflow(1)} waiting={1} onRun={vi.fn()} />);
    expect(container.querySelectorAll('[data-tone]')).toHaveLength(1);
    expect(container.querySelector('[data-tone="waiting"]')?.textContent).toContain('Waiting for a decision');
  });
});

describe('new workflow dialog', () => {
  it('leads to "Describe workflow"', () => {
    setLocalePreference('en');
    const onClose = vi.fn();
    render(<NewWorkflowDialog open onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Describe workflow' }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Generate draft' })).toBeTruthy();
  });
});
