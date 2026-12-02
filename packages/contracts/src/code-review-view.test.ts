import { describe, expect, it } from 'vitest';
import { mergeReviews, type ReviewerResult, type ReviewFinding } from './code-review-merge.ts';
import { lastJsonBlock, rankFindings, reviewLineOfRun, reviewViewOfRun, reviewViewOfStepOutput, severityCounts } from './code-review-view.ts';
import type { ReviewerChoice } from './code-review.ts';

/** PLQ-542 (D52): one view of a code review for the UI, from a workflow step or one agent run. */

const f = (over: Partial<ReviewFinding>): ReviewFinding => ({ severity: 'minor', file: 'src/a.ts', lineStart: 10, lineEnd: 10, title: 'x', body: '', suggestion: null, ...over });
const reviewer = (index: number, provider: string, model: string, findings: ReviewFinding[]): ReviewerResult => ({ index, provider, model, status: 'succeeded', findings });
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;

const choice: ReviewerChoice = {
  spec: { kind: 'different_from_author' },
  provider: 'codex',
  model: 'default',
  reason: 'other_provider',
  authors: [{ provider: 'claude', model: 'sonnet' }],
  skipped: [{ provider: 'gemini', why: 'limit', window: 'Session (5 hours)', usedPercent: 96 }],
};

describe('rankFindings', () => {
  it('ranks by severity first, then by the number of models (D52)', () => {
    const ranked = rankFindings([
      { severity: 'nit', models: 3, title: 'nit by 3' },
      { severity: 'major', models: 1, title: 'major by 1' },
      { severity: 'blocker', models: 1, title: 'blocker by 1' },
      { severity: 'major', models: 2, title: 'major by 2' },
    ]);
    expect(ranked.map((r) => r.title)).toEqual(['blocker by 1', 'major by 2', 'major by 1', 'nit by 3']);
  });

  it('counts findings per severity', () => {
    expect(severityCounts([{ severity: 'major' }, { severity: 'major' }, { severity: 'nit' }])).toMatchObject({ blocker: 0, major: 2, minor: 0, nit: 1, question: 0 });
  });
});

describe('reviewViewOfStepOutput', () => {
  it('reads a multi-model step output: merged findings with their models, reviewers, authors and judge', () => {
    const results = [
      reviewer(0, 'codex', 'default', [f({ severity: 'major', title: 'Null check missing in parser', lineStart: 10 }), f({ severity: 'nit', file: 'b.ts', title: 'Typo' })]),
      reviewer(1, 'claude', 'opus', [f({ severity: 'minor', title: 'Null check missing in parser', lineStart: 11 }), f({ severity: 'blocker', file: 'c.ts', title: 'SQL injection' })]),
    ];
    const merged = mergeReviews(results);
    const output = json({
      verdict: merged.verdict,
      securityRisk: false,
      findings: merged.findings,
      reviewers: results.map(({ findings, ...r }) => ({ ...r, findings: findings.length, agentRunId: `run-${r.index}`, reviewer: { ...choice, provider: r.provider, model: r.model } })),
      authors: [{ provider: 'claude', model: 'sonnet' }],
      judge: 'unavailable',
    });
    const view = reviewViewOfStepOutput(output)!;
    expect(view.verdict).toBe('request_changes');
    expect(view.findings.map((x) => [x.severity, x.title, x.models])).toEqual([
      ['blocker', 'SQL injection', 1],
      ['major', 'Null check missing in parser', 2],
      ['nit', 'Typo', 1],
    ]);
    expect(view.findings[1]!.foundBy.map((b) => `${b.provider}/${b.model}`)).toEqual(['codex/default', 'claude/opus']);
    expect(view.reviewers.map((r) => [r.provider, r.model, r.agentRunId, r.findings, r.choice?.reason])).toEqual([
      ['codex', 'default', 'run-0', 2, 'other_provider'],
      ['claude', 'opus', 'run-1', 2, 'other_provider'],
    ]);
    expect(view.authors).toEqual([{ provider: 'claude', model: 'sonnet' }]);
    expect(view.judge).toBe('unavailable');
  });

  it('reads a single reviewer step: its own findings, the run model and the authors of its choice', () => {
    const view = reviewViewOfStepOutput({
      verdict: 'approve',
      findings: [
        { severity: 'nit', title: 'Rename' },
        { severity: '[Major]', title: 'Leak', file: 'x.ts', line: '4' },
      ],
      provider: 'codex',
      model: 'default',
      agentRunId: 'r1',
      reviewer: choice,
    })!;
    expect(view.findings.map((x) => [x.severity, x.title, x.lineStart, x.models])).toEqual([
      ['major', 'Leak', 4, 1],
      ['nit', 'Rename', null, 1],
    ]);
    expect(view.reviewers).toEqual([expect.objectContaining({ provider: 'codex', model: 'default', agentRunId: 'r1', findings: 2 })]);
    expect(view.authors).toEqual([{ provider: 'claude', model: 'sonnet' }]);
    expect(view.judge).toBeNull();
  });

  it('is null for steps that are no review and tolerates malformed (untrusted) entries', () => {
    expect(reviewViewOfStepOutput({ result: 'done', provider: 'claude', model: 'sonnet' })).toBeNull();
    expect(reviewViewOfStepOutput(null)).toBeNull();
    const view = reviewViewOfStepOutput({ findings: [null, 'x', { title: '' }, { title: 'Kept', foundBy: 'nope', models: -2 }], reviewers: [null, { provider: 'codex', status: 'weird' }] })!;
    expect(view.findings).toHaveLength(1);
    expect(view.findings[0]).toMatchObject({ title: 'Kept', models: 1, foundBy: [] });
    expect(view.reviewers).toEqual([expect.objectContaining({ provider: 'codex', status: 'failed', choice: null })]);
  });
});

describe('reviewViewOfRun / reviewLineOfRun', () => {
  const answer = [
    'Looks mostly fine.',
    '```json',
    JSON.stringify({
      verdict: 'request_changes',
      securityRisk: true,
      findings: [
        { severity: 'blocker', title: 'Secret logged' },
        { severity: 'minor', title: 'Naming' },
      ],
    }),
    '```',
  ].join('\n');

  it('reads a reviewer run (chat, automation): its choice, authors and the findings of its JSON block', () => {
    const run = { id: 'r1', provider: 'codex', model: 'default', context: { reviewer: choice, workflowRunId: 'w1' }, result: answer };
    const view = reviewViewOfRun(run)!;
    expect(view.securityRisk).toBe(true);
    expect(view.findings.map((x) => x.title)).toEqual(['Secret logged', 'Naming']);
    expect(view.authors).toEqual([{ provider: 'claude', model: 'sonnet' }]);
    expect(reviewLineOfRun(run)).toEqual({
      provider: 'codex',
      model: 'default',
      authors: [{ provider: 'claude', model: 'sonnet' }],
      reason: 'other_provider',
      verdict: 'request_changes',
      securityRisk: true,
      findings: 2,
      blockers: 1,
      majors: 0,
      workflowRunId: 'w1',
    });
  });

  it('shows a reviewer run without findings, and skips ordinary runs', () => {
    expect(reviewViewOfRun({ id: 'r', provider: 'codex', model: null, context: { reviewer: choice }, result: 'No issues.' })?.findings).toEqual([]);
    expect(reviewViewOfRun({ id: 'r', provider: 'claude', model: 'sonnet', context: {}, result: 'Hello ```json\n{"a":1}\n```' })).toBeNull();
    expect(reviewLineOfRun({ id: 'r', provider: 'claude', model: 'sonnet', context: null, result: null })).toBeNull();
  });

  it('a run without a reviewer choice but with a findings block is a review (e.g. the catalog code reviewer in chat)', () => {
    const view = reviewViewOfRun({ id: 'r', provider: 'claude', model: 'sonnet', context: { authorModels: [{ provider: 'codex', model: 'default' }] }, result: answer })!;
    expect(view.authors).toEqual([{ provider: 'codex', model: 'default' }]);
    expect(view.reviewers[0]!.choice).toBeNull();
  });
});

describe('lastJsonBlock', () => {
  it('takes the last parseable block, else a trailing object', () => {
    expect(lastJsonBlock('```json\n{"a":1}\n```\ntext\n```json\n{"b":2}\n```')).toEqual({ b: 2 });
    expect(lastJsonBlock('```json\n{"a":1}\n```\n```json\nnot json\n```')).toEqual({ a: 1 });
    expect(lastJsonBlock('Review done\n{"verdict":"approve"}')).toEqual({ verdict: 'approve' });
    expect(lastJsonBlock('no json here')).toBeNull();
  });
});
