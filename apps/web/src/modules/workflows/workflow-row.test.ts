import { describe, expect, it, vi } from 'vitest';
import type { WorkflowListItem } from './types';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({}), formatDateParts: () => '', formatRelative: () => '', formatTime: () => '' }));
vi.mock('./api', () => ({ useDeleteWorkflow: () => ({}), useDuplicateWorkflow: () => ({}) }));

const { kindCounts } = await import('./WorkflowRow');

describe('workflow row step chips', () => {
  it('counts steps by kind without start and end', () => {
    const graph = {
      nodes: [{ kind: 'start' }, { kind: 'agent' }, { kind: 'approval' }, { kind: 'agent' }, { kind: 'end' }],
      edges: [],
    } as unknown as WorkflowListItem['graph'];
    expect(kindCounts({ graph })).toEqual([
      ['agent', 2],
      ['approval', 1],
    ]);
  });
});
