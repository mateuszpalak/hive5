import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { mergeReviews, type ReviewerResult, type ReviewFinding, type ReviewView } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

/** PLQ-542 (D52): the code review panel with model chips. */

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, ...rest }: { children: ReactNode; to: string; params: { runId: string } }) => (
    <a href={to.replace('$runId', params.runId)} {...rest}>
      {children}
    </a>
  ),
}));

const { ReviewFindingsPanel, reviewerNotices } = await import('./ReviewFindingsPanel');

const names = { claude: 'Claude', codex: 'Codex' };
const f = (over: Partial<ReviewFinding>): ReviewFinding => ({ severity: 'minor', file: 'src/a.ts', lineStart: 10, lineEnd: 10, title: 'x', body: '', suggestion: null, ...over });
const reviewer = (index: number, provider: string, model: string, findings: ReviewFinding[]): ReviewerResult => ({ index, provider, model, status: 'succeeded', findings });

function multiReview(): ReviewView {
  const results = [
    reviewer(0, 'codex', 'default', [
      f({ severity: 'nit', title: 'Typo in comment', file: 'b.ts' }),
      f({ severity: 'major', title: 'Missing null check in parser', body: 'It crashes on empty input.', suggestion: 'Return early.' }),
    ]),
    reviewer(1, 'claude', 'opus', [f({ severity: 'major', title: 'Missing null check in parser', lineStart: 11 }), f({ severity: 'major', title: 'Race in cache', file: 'c.ts' })]),
  ];
  const merged = mergeReviews(results, undefined, 'unavailable');
  return {
    verdict: merged.verdict,
    securityRisk: true,
    findings: merged.findings,
    reviewers: [
      {
        index: 0,
        provider: 'codex',
        model: 'default',
        status: 'succeeded',
        agentRunId: 'run-a',
        findings: 2,
        choice: {
          spec: { kind: 'different_from_author' },
          provider: 'codex',
          model: 'default',
          reason: 'other_provider',
          authors: [],
          skipped: [{ provider: 'gemini', why: 'limit', usedPercent: 96.4 }],
        },
        error: null,
      },
      { index: 1, provider: 'claude', model: 'opus', status: 'succeeded', agentRunId: 'run-b', findings: 2, choice: null, error: null },
      { index: 2, provider: 'codex', model: 'gpt-6.2-sol', status: 'skipped', agentRunId: null, findings: 0, choice: null, error: null },
    ],
    authors: [{ provider: 'claude', model: 'sonnet' }],
    judge: 'unavailable',
  };
}

afterEach(() => {
  cleanup();
  setLocalePreference('en');
});

describe('ReviewFindingsPanel', () => {
  it('shows the author and reviewer models, the verdict, and the findings ranked by severity then models', () => {
    setLocalePreference('en');
    render(<ReviewFindingsPanel review={multiReview()} names={names} />);
    const panel = screen.getByTestId('review-findings');
    const models = within(panel).getByLabelText('Models of this review');
    expect(models.textContent).toContain('Code:Claude sonnet');
    expect(models.textContent).toContain('Codex default');
    expect(models.textContent).toContain('Claude opus');
    expect(within(panel).getByText('Changes requested')).toBeTruthy();
    expect(within(panel).getByText('Security risk')).toBeTruthy();
    expect(within(panel).getByText('3 findings')).toBeTruthy();
    // severity first, then the number of models: the major found by both models comes first
    const titles = [...panel.querySelectorAll('ol > li')].map((li) => li.textContent ?? '');
    expect(titles).toHaveLength(3);
    expect(titles[0]).toContain('Missing null check in parser');
    expect(titles[0]).toContain('Found by 2 models');
    expect(titles[1]).toContain('Race in cache');
    expect(titles[2]).toContain('Typo in comment');
    expect(within(panel).getAllByTestId('found-by-many')).toHaveLength(1);
  });

  it('explains the model choice, skipped providers and reviewers, and the judge', () => {
    setLocalePreference('en');
    render(<ReviewFindingsPanel review={multiReview()} names={names} />);
    const notices = screen.getByTestId('review-notices').textContent ?? '';
    expect(notices).toContain('Codex default: another provider than the author.');
    expect(notices).toContain('Gemini skipped: the limit is at 96%.');
    expect(notices).toContain('Codex gpt-6.2-sol: skipped by a person');
    expect(notices).toContain('unclear pairs were matched by file and line');
  });

  it('expands a finding with its body, suggestion and what each model said; links the reviewer runs', () => {
    setLocalePreference('en');
    render(<ReviewFindingsPanel review={multiReview()} names={names} />);
    fireEvent.click(screen.getAllByText('Missing null check in parser')[0]!);
    expect(screen.getByText('It crashes on empty input.')).toBeTruthy();
    expect(screen.getByText('Suggestion')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open the run of Codex default/ }).getAttribute('href')).toBe('/agents/runs/run-a');
    expect(screen.getByRole('link', { name: /Open the run of Claude opus/ }).getAttribute('href')).toBe('/agents/runs/run-b');
  });

  it('is translated to Polish', () => {
    setLocalePreference('pl');
    render(<ReviewFindingsPanel review={multiReview()} names={names} />);
    const panel = screen.getByTestId('review-findings');
    expect(within(panel).getByText('Wymaga zmian')).toBeTruthy();
    expect(within(panel).getByText('3 uwagi')).toBeTruthy();
    expect(within(panel).getByText('Zgłosiły 2 modele')).toBeTruthy();
    expect(within(panel).getByLabelText('Modele tej recenzji').textContent).toContain('Kod:');
  });

  it('a single reviewer with no findings says so; an unknown author is shown as unknown', () => {
    setLocalePreference('en');
    render(
      <ReviewFindingsPanel
        review={{
          verdict: 'approve',
          securityRisk: false,
          findings: [],
          reviewers: [{ index: 0, provider: 'codex', model: null, status: 'succeeded', agentRunId: null, findings: 0, choice: null, error: null }],
          authors: [],
          judge: null,
        }}
        names={names}
      />,
    );
    expect(screen.getByText('No findings.')).toBeTruthy();
    expect(screen.getByText('No blocking findings')).toBeTruthy();
    expect(screen.getByText('unknown model')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('reviewerNotices leaves out concrete choices', () => {
    setLocalePreference('en');
    const review = multiReview();
    review.reviewers[0]!.choice = { ...review.reviewers[0]!.choice!, reason: 'model', skipped: [] };
    expect(reviewerNotices(review.reviewers, names)).toEqual([]);
  });
});
