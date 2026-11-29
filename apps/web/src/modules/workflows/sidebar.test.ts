import { describe, expect, it } from 'vitest';
import { workflowsView } from './Sidebar';

describe('Workflow section sidebar (PLQ-445)', () => {
  it('marks the view of the list, a run page and an editor', () => {
    expect(workflowsView('/workflows', {})).toBe('workflows');
    expect(workflowsView('/workflows', { tab: 'runs' })).toBe('runs');
    expect(workflowsView('/workflows', { tab: 'approvals' })).toBe('approvals');
    expect(workflowsView('/workflows', { tab: 'nope' })).toBe('workflows');
    expect(workflowsView('/workflows/runs/r1', {})).toBe('runs');
    expect(workflowsView('/workflows/w1', {})).toBe('workflows');
    expect(workflowsView('/chat', {})).toBeNull();
  });
});
