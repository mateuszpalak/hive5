import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardDecision } from '@hive/contracts';

const server = vi.hoisted(() => ({ privateView: undefined as object | undefined, asked: [] as string[] }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: {
    get: async (url: string) => {
      server.asked.push(url);
      if (url === '/api/agents/runs/ar1')
        return {
          run: { id: 'ar1', prompt: 'Export the orders', context: {}, payer: { userId: 'me', name: 'Me', rule: 'acting_user' }, ...(server.privateView ? { privateView: server.privateView } : {}) },
          agent: { id: 'ag', name: 'Builder' },
          events: [],
          approvals: [{ id: 'ap1', tool: 'Bash', detail: '', input: { command: 'git push' }, status: 'pending' }],
          live: true,
        };
      if (url === '/api/agents/runs/ar1/plans') return { plans: [{ id: 'p1', markdown: 'First the export', version: 1 }] };
      if (url === '/api/agents/reviews/by-runs')
        return {
          runs: [{ runId: 'ar1', reviewId: 'rv1' }],
          reviews: [{ id: 'rv1', status: 'to_review', revisionRunId: null, versions: [{ version: 3, runId: 'ar1', files: [{}], additions: 1, deletions: 0 }] }],
        };
      if (url === '/api/agents/reviews/rv1/diff')
        return {
          diff: {
            reviewId: 'rv1',
            from: null,
            to: 3,
            truncated: false,
            files: [
              {
                path: 'src/export.ts',
                oldPath: null,
                change: 'modified',
                additions: 1,
                deletions: 0,
                binary: false,
                truncated: false,
                hunks: [{ header: '@@ -1 +1 @@', oldStart: 1, newStart: 1, lines: [{ kind: 'add', oldNo: null, newNo: 1, text: 'const rows = 10;' }] }],
              },
            ],
          },
        };
      throw new Error(`unexpected ${url}`);
    },
  },
  useWsEvent: () => {},
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => true }),
}));
vi.mock('@tanstack/react-router', async () => ({ ...(await vi.importActual<object>('@tanstack/react-router')), Link: ({ children }: { children: React.ReactNode }) => <a href="/x">{children}</a> }));

const { AgentDecisionDetailsSlot } = await import('./DecisionDetails');

const show = (kind: DashboardDecision['kind'], ref: Record<string, string>) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentDecisionDetailsSlot decision={{ kind, ref }} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  server.privateView = undefined;
  server.asked = [];
});
afterEach(cleanup);

describe('details of an agent item (PLQ-915)', () => {
  it('shows the operation, who pays and the diff, with nothing to decide or to comment', async () => {
    show('tool_approval', { runId: 'ar1', approvalId: 'ap1' });
    expect(await screen.findByText('const rows = 10;')).toBeTruthy();
    const text = screen.getByTestId('agent-decision-details').textContent;
    for (const part of ['Builder', 'Ty', 'git push', 'Export the orders', 'src/export.ts']) expect(text).toContain(part);
    expect(screen.queryByRole('button', { name: /Zatwierdź|Odrzuć|linię|wiersz/ })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows the plan that waits', async () => {
    show('plan', { runId: 'ar1', planId: 'p1' });
    expect(await screen.findByText('First the export')).toBeTruthy();
    expect(await screen.findByText('const rows = 10;')).toBeTruthy();
  });

  it('shows no content of a private run and does not ask for it (D11)', async () => {
    server.privateView = { reason: 'dm' };
    show('tool_approval', { runId: 'ar1', approvalId: 'ap1' });
    const text = (await screen.findByTestId('agent-decision-details')).textContent;
    expect(text).toContain('Ty');
    expect(text).not.toMatch(/git push|Export the orders/);
    expect(server.asked).toEqual(['/api/agents/runs/ar1']);
  });

  it('leaves workflow items to the workflows module', () => {
    expect(show('workflow_gate', { runId: 'r1', nodeId: 'gate' }).container.textContent).toBe('');
  });
});
