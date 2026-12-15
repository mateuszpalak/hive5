import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AgentDetails } from './types';

const totals = (costUsd: number) => ({ turns: 2, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, costPartial: true });
let agent: Partial<AgentDetails> = {};

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useBreadcrumbTail: () => undefined }));
vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ agentId: 'a1' }),
  Link: ({ children, to, params: _p, ...rest }: { children: ReactNode; to: string; params?: unknown }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('./api', () => ({
  useAgent: () => ({ data: { agent }, isLoading: false, error: null }),
  useAgentUsage: (_id: string, _days: number, enabled: boolean) =>
    enabled
      ? {
          isLoading: false,
          data: {
            totals: totals(3.5),
            perDay: [{ day: '2026-12-14', totals: totals(3.5) }],
            perAgent: [],
            perUser: [
              { userId: 'u1', name: 'Mati', totals: totals(2.5) },
              { userId: 'u2', name: 'Priya', totals: totals(1) },
            ],
            from: '2026-12-08T00:00:00Z',
            to: '2026-12-15T00:00:00Z',
            perRun: [
              {
                runId: 'r1',
                prompt: 'Review PR #212',
                status: 'succeeded',
                startedAt: '2026-12-14T10:00:00Z',
                trigger: 'chat',
                private: false,
                payer: { kind: 'user', id: 'u1', name: 'Mati' },
                totals: totals(2.5),
              },
              { runId: 'r2', prompt: '', status: 'succeeded', startedAt: '2026-12-14T09:00:00Z', trigger: 'dm', private: true, payer: { kind: 'user', id: 'u2', name: 'Priya' }, totals: totals(1) },
            ],
          },
        }
      : { isLoading: false, data: undefined },
}));

const { AgentUsagePage } = await import('./AgentUsagePage');

afterEach(cleanup);

describe('AgentUsagePage (D11)', () => {
  it('shows cost per payer and hides the content of another person’s private run', () => {
    agent = { id: 'a1', name: 'Code Reviewer', usage30d: totals(3.5) } as unknown as AgentDetails;
    render(<AgentUsagePage />);
    expect(screen.getByRole('heading', { name: 'Zużycie i koszt' })).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'Mati' }).getAttribute('aria-valuenow')).toBe('71');
    expect(screen.getByText('Review PR #212').closest('a')?.getAttribute('href')).toBe('/agents/runs/$runId');
    const hidden = screen.getByText('Przebieg prywatny innej osoby');
    expect(hidden.closest('a')).toBeNull();
    expect(screen.getAllByText(/≥ \$/).length).toBeGreaterThan(0);
  });

  it('tells people who are not the owner or an admin that only they see usage', () => {
    agent = { id: 'a1', name: 'Code Reviewer', usage30d: null } as unknown as AgentDetails;
    render(<AgentUsagePage />);
    expect(screen.getByText('Zużycie i koszt agenta widzą tylko jego właściciel i administratorzy.')).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });
});
