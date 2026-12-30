import { runWorkSummariesResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { AgentRunDetails, ResultVersion, ReviewerChoice } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/review-findings/ReviewFindingsPanel')),
  ...(await vi.importActual<object>('@/app/review-findings/messages')),
  useProviderNames: () => ({ claude: 'Claude', codex: 'Codex' }),
  api: { get: (...args: unknown[]) => get(...args) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, hasRole: () => false }),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, hash, search: _s, ...rest }: { children: ReactNode; to: string; params: { runId: string }; hash?: string; search?: unknown }) => (
    <a href={`${to.replace('$runId', params.runId)}${hash ? `#${hash}` : ''}`} {...rest}>
      {children}
    </a>
  ),
}));

const { VersionModels, RunCodeReview, ChatCodeReviewCard } = await import('./CodeReview');

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  get.mockReset();
});

const version = (extra: Partial<ResultVersion>): ResultVersion => ({
  id: 'v1',
  version: 1,
  runId: 'run1',
  commitSha: '1'.repeat(40),
  feedback: null,
  feedbackBy: null,
  files: [],
  additions: 0,
  deletions: 0,
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  createdAt: '2026-12-02T10:00:00Z',
  ...extra,
});

const choice: ReviewerChoice = {
  spec: { kind: 'different_from_author' },
  provider: 'codex',
  model: 'default',
  reason: 'other_provider',
  authors: [{ provider: 'claude', model: 'sonnet' }],
  skipped: [],
};

describe('VersionModels (D28)', () => {
  it('names the author model and links each review run (a workflow review to its run page)', () => {
    wrap(
      <VersionModels
        version={version({
          author: { provider: 'claude', model: 'sonnet' },
          reviewers: [
            { runId: 'r1', provider: 'codex', model: 'default', workflowRunId: 'w1', status: 'succeeded' },
            { runId: 'r2', provider: 'claude', model: 'opus', workflowRunId: null, status: 'running' },
          ],
        })}
      />,
    );
    const line = screen.getByTestId('version-models');
    expect(line.textContent).toContain('Code:Claude sonnet');
    expect(screen.getByRole('link', { name: 'Open the review run of Codex default' }).getAttribute('href')).toBe('/workflows/runs/w1');
    const opus = screen.getByRole('link', { name: 'Open the review run of Claude opus' });
    expect(opus.getAttribute('href')).toBe('/agents/runs/r2');
    expect(opus.textContent).toContain('(in progress)');
  });

  it('says nothing about a review that does not exist, and still shows one that failed (PLQ-941)', () => {
    wrap(<VersionModels version={version({ author: { provider: 'codex', model: null }, reviewers: [] })} />);
    expect(screen.getByTestId('version-models').textContent).toBe('Code:Codex');
    cleanup();
    const failed = version({ author: { provider: 'codex', model: null }, reviewers: [{ runId: 'r3', provider: 'claude', model: 'opus', workflowRunId: null, status: 'failed' }] });
    wrap(<VersionModels version={failed} showAuthor={false} />);
    expect(screen.getByTestId('version-models').textContent).toBe('Code review:Claude opus(did not finish)');
  });

  it('is hidden for older servers', () => {
    wrap(<VersionModels version={version({})} />);
    expect(screen.queryByTestId('version-models')).toBeNull();
  });
});

const run = (extra: Partial<AgentRunDetails>): AgentRunDetails =>
  ({
    id: 'run9',
    agentId: 'a1',
    orgId: 'o1',
    actingUserId: 'u1',
    status: 'succeeded',
    prompt: 'Review the PR',
    context: {},
    result: null,
    error: null,
    usage: null,
    startedAt: '2026-12-02T10:00:00Z',
    finishedAt: '2026-12-02T10:01:00Z',
    provider: 'codex',
    model: 'default',
    runner: 'server',
    cwd: null,
    eventCount: 0,
    ...extra,
  }) as AgentRunDetails;

const answer = [
  'Two issues.',
  '```json',
  JSON.stringify({
    verdict: 'request_changes',
    findings: [
      { severity: 'minor', title: 'Naming' },
      { severity: 'blocker', title: 'Secret in log', file: 'src/log.ts', lineStart: 3 },
    ],
  }),
  '```',
].join('\n');

describe('RunCodeReview', () => {
  it('shows a reviewer run its findings, ranked, with the models', () => {
    wrap(<RunCodeReview run={run({ context: { reviewer: choice }, result: answer })} />);
    const items = [...screen.getByTestId('review-findings').querySelectorAll('ol > li')].map((li) => li.textContent ?? '');
    expect(items[0]).toContain('Secret in log');
    expect(items[0]).toContain('src/log.ts:3');
    expect(items[1]).toContain('Naming');
    expect(screen.getByLabelText('Models of this review').textContent).toMatch(/Code:Claude sonnet.*Review:Codex default/);
  });

  it('a reviewer of a multi-model workflow step links to the merged findings', () => {
    wrap(
      <RunCodeReview run={run({ context: { reviewer: choice, workflowRunId: 'w1', workflowNodeId: 'review', idempotencyKey: 'wf:w1:review:1#r2' } as AgentRunDetails['context'], result: answer })} />,
    );
    expect(screen.getByText('One reviewer of a multi-model review; the workflow run shows the merged list.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open the merged findings/ }).getAttribute('href')).toBe('/workflows/runs/w1');
  });

  it('nothing for an ordinary run or one still working', () => {
    wrap(<RunCodeReview run={run({ result: 'Hello' })} />);
    wrap(<RunCodeReview run={run({ status: 'running', context: { reviewer: choice }, result: answer })} />);
    expect(screen.queryByTestId('review-findings')).toBeNull();
  });
});

describe('ChatCodeReviewCard', () => {
  it('reads the batched work summary and links to the findings on the run page', async () => {
    get.mockResolvedValue({
      summaries: [
        {
          runId: 'run9',
          status: 'succeeded',
          startedAt: '2026-12-02T10:00:00Z',
          finishedAt: null,
          steps: 0,
          errors: 0,
          tools: [],
          current: null,
          single: null,
          review: {
            provider: 'codex',
            model: 'default',
            authors: [{ provider: 'claude', model: 'sonnet' }],
            reason: 'other_provider',
            verdict: 'request_changes',
            securityRisk: false,
            findings: 2,
            blockers: 1,
            majors: 0,
            workflowRunId: null,
          },
        },
      ],
    });
    wrap(<ChatCodeReviewCard messageId="m1" channelId="c1" agentId="a1" runId="run9" streaming={false} />);
    const card = await screen.findByTestId('chat-code-review');
    expect(card.textContent).toContain('Changes requested');
    expect(card.textContent).toContain('2 findings');
    expect(card.textContent).toContain('Blocker · 1');
    expect(card.textContent).toMatch(/Code:Claude sonnet.*Review:Codex default/);
    expect(screen.getByRole('link', { name: /Open the findings/ }).getAttribute('href')).toBe('/agents/runs/run9#uwagi');
    expect(get).toHaveBeenCalledWith('/api/agents/runs/summaries', runWorkSummariesResponseSchema, { query: { ids: 'run9' } });
  });

  it('nothing for a reply that is no review', async () => {
    get.mockResolvedValue({ summaries: [{ runId: 'run8', status: 'succeeded', startedAt: '2026-12-02T10:00:00Z', finishedAt: null, steps: 0, errors: 0, tools: [], current: null, single: null }] });
    wrap(<ChatCodeReviewCard messageId="m1" channelId="c1" agentId="a1" runId="run8" streaming={false} />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByTestId('chat-code-review')).toBeNull();
  });
});
