import { describe, expect, it } from 'vitest';
import { chooseReviewer, type ReviewerCandidate } from './code-review.ts';
import {
  ambiguousPairs,
  compareFindings,
  findingPairKey,
  mergeReviews,
  normalizeSeverity,
  parseFindings,
  parseJudgeAnswer,
  renderMergedReview,
  titleSimilarity,
  type ReviewerResult,
  type ReviewFinding,
} from './code-review-merge.ts';

/** PLQ-541 (D52): several reviewers, one merged list. */

const f = (over: Partial<ReviewFinding>): ReviewFinding => ({ severity: 'minor', file: 'src/a.ts', lineStart: 10, lineEnd: 10, title: 'x', body: '', suggestion: null, ...over });
const reviewer = (index: number, provider: string, findings: ReviewFinding[], extra: Partial<ReviewerResult> = {}): ReviewerResult => ({
  index,
  provider,
  model: `${provider}-m`,
  status: 'succeeded',
  findings,
  ...extra,
});

describe('parseFindings', () => {
  it('keeps well-formed findings of untrusted output and normalizes them', () => {
    expect(
      parseFindings([
        { severity: '[Blocker]', file: './src/x.ts', lineStart: '12', lineEnd: 8, title: ' Bad ', body: 'why', suggestion: '' },
        { severity: 'nitpick', title: 'n' },
        { title: '' },
        'nope',
        null,
      ]),
    ).toEqual([
      { severity: 'blocker', file: './src/x.ts', lineStart: 12, lineEnd: 12, title: 'Bad', body: 'why', suggestion: null },
      { severity: 'nit', file: null, lineStart: null, lineEnd: null, title: 'n', body: '', suggestion: null },
    ]);
    expect(parseFindings('x')).toEqual([]);
    expect(parseFindings(new Array(150).fill({ title: 't' }))).toHaveLength(100);
    expect(['MAJOR', 'question', 'whatever', 'critical'].map(normalizeSeverity)).toEqual(['major', 'question', 'minor', 'blocker']);
  });
});

describe('compareFindings', () => {
  it('same file, lines within 3 and similar titles: same; other files: different', () => {
    expect(titleSimilarity('SQL injection in user query', 'User query open to SQL injection')).toBeGreaterThanOrEqual(0.5);
    expect(compareFindings(f({ title: 'SQL injection in user query', lineStart: 10, lineEnd: 12 }), f({ title: 'User query open to SQL injection', file: 'a/src/a.ts', lineStart: 15 }))).toBe('same');
    expect(compareFindings(f({ title: 'SQL injection' }), f({ title: 'SQL injection', file: 'src/b.ts' }))).toBe('different');
  });

  it('near lines with other words, or the same words far apart: ambiguous', () => {
    expect(compareFindings(f({ title: 'Off by one in loop bound' }), f({ title: 'Iteration skips the last element', lineStart: 11 }))).toBe('ambiguous');
    expect(compareFindings(f({ title: 'Token compared with equals', lineStart: 10 }), f({ title: 'Token compared with equals', lineStart: 200 }))).toBe('ambiguous');
    expect(compareFindings(f({ title: 'Unrelated naming', lineStart: 10 }), f({ title: 'Slow query', lineStart: 200 }))).toBe('different');
  });
});

describe('mergeReviews', () => {
  const sqlA = f({ severity: 'major', file: 'src/db.ts', lineStart: 10, lineEnd: 12, title: 'SQL injection in user query', suggestion: 'use params' });
  const sqlB = f({ severity: 'blocker', file: 'src/db.ts', lineStart: 11, title: 'User query is open to SQL injection' });
  const nitA = f({ severity: 'nit', file: 'src/ui.ts', title: 'Typo in label' });
  const minorB = f({ severity: 'minor', file: 'src/z.ts', title: 'Unused import' });
  const minorC = f({ severity: 'minor', file: 'src/z.ts', title: 'Unused import of fs' });

  it('one row per issue: the higher severity, every model that found it; ranked by severity, then models', () => {
    const merged = mergeReviews([reviewer(0, 'claude', [sqlA, nitA]), reviewer(1, 'codex', [sqlB, minorB]), reviewer(2, 'gemini', [minorC])]);
    expect(merged.findings.map((x) => [x.severity, x.title, x.models])).toEqual([
      ['blocker', 'User query is open to SQL injection', 2],
      ['minor', 'Unused import', 2],
      ['nit', 'Typo in label', 1],
    ]);
    expect(merged.findings[0]).toMatchObject({
      lineStart: 10,
      lineEnd: 12,
      suggestion: 'use params',
      foundBy: [
        { reviewer: 0, severity: 'major' },
        { reviewer: 1, severity: 'blocker' },
      ],
    });
    expect(merged).toMatchObject({ verdict: 'request_changes', blockers: 1, majors: 0, securityRisk: false, judge: 'not_needed' });
  });

  it('a finding found by one model never outranks a more severe one, but ties go to agreement', () => {
    const merged = mergeReviews([
      reviewer(0, 'claude', [f({ severity: 'major', file: 'b.ts', title: 'Alone' }), f({ severity: 'minor', file: 'c.ts', title: 'Shared thing' })]),
      reviewer(1, 'codex', [f({ severity: 'minor', file: 'c.ts', title: 'Shared thing' }), f({ severity: 'minor', file: 'a.ts', title: 'Single' })]),
    ]);
    expect(merged.findings.map((x) => x.title)).toEqual(['Alone', 'Shared thing', 'Single']);
  });

  it('verdict: approve without blockers or majors; a security risk from any reviewer counts; skipped / blocked are left out', () => {
    const merged = mergeReviews([reviewer(0, 'claude', [nitA], { securityRisk: true }), reviewer(1, 'codex', [sqlB], { status: 'skipped' })]);
    expect(merged).toMatchObject({ verdict: 'approve', securityRisk: true, blockers: 0 });
    expect(mergeReviews([reviewer(0, 'claude', [], { majors: 2 })]).verdict).toBe('request_changes');
  });

  it('ambiguous pairs go to the judge; pairs it did not decide fall back to the heuristic', () => {
    const reviews = [reviewer(0, 'claude', [f({ title: 'Off by one in loop bound' })]), reviewer(1, 'codex', [f({ title: 'Iteration skips the last element', lineStart: 11 })])];
    const pairs = ambiguousPairs(reviews);
    expect(pairs).toEqual([{ key: findingPairKey({ reviewer: 0, finding: 0 }, { reviewer: 1, finding: 0 }), a: { reviewer: 0, finding: 0 }, b: { reviewer: 1, finding: 0 } }]);
    expect(mergeReviews(reviews).findings).toHaveLength(2);
    const judged = parseJudgeAnswer('Sure: {"same": [true]}', pairs)!;
    expect(mergeReviews(reviews, judged, 'used').findings).toHaveLength(1);
    expect(parseJudgeAnswer('{"same": [true, false]}', pairs)).toBeNull();
    expect(parseJudgeAnswer('no json', pairs)).toBeNull();
  });
});

describe('renderMergedReview', () => {
  it('names the models, the authors and who was skipped, and ends with the JSON block', () => {
    const reviews = [reviewer(0, 'codex', [f({ severity: 'major', title: 'Bad', body: 'line1\nline2', lineEnd: 12 })]), { ...reviewer(1, 'gemini', []), status: 'skipped' as const }];
    const text = renderMergedReview(mergeReviews(reviews), reviews, [{ provider: 'claude', model: 'sonnet' }], { claude: 'Claude', codex: 'Codex' });
    expect(text).toContain('## Code review by 1 model');
    expect(text).toContain('Reviewed by: Codex codex-m.');
    expect(text).toContain('Code written by: Claude sonnet.');
    expect(text).toContain('Skipped by a person: gemini gemini-m.');
    expect(text).toContain('1. **[major] Bad** `src/a.ts:10-12` (found by Codex codex-m)\n   line1\n   line2');
    expect(text).toMatch(/```json\n\{"verdict":"request_changes","blockers":0,"majors":1,"securityRisk":false\}\n```$/);
  });
});

describe('chooseReviewer with other reviewers (taken)', () => {
  const claude: ReviewerCandidate = { id: 'claude', models: ['sonnet', 'opus'] };
  const codex: ReviewerCandidate = { id: 'codex', models: ['default', 'gpt-6.2-sol'] };
  const auto = { kind: 'different_from_author' } as const;
  const agent = { provider: 'claude', model: 'sonnet' };

  it('a second "different from the author" avoids the first one model', () => {
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], taken: [{ provider: 'codex', model: 'default' }], agent, candidates: [claude, codex] });
    expect(c).toMatchObject({ provider: 'claude', model: 'opus', reason: 'other_model', authors: [{ provider: 'claude', model: 'sonnet' }] });
  });

  it('when avoiding leaves only the author model, the taken ones are ignored', () => {
    const c = chooseReviewer({
      spec: auto,
      authors: [{ provider: 'claude', model: 'sonnet' }],
      taken: [{ provider: 'codex', model: 'default' }],
      agent,
      candidates: [
        { id: 'claude', models: ['sonnet'] },
        { id: 'codex', models: ['default'] },
      ],
    });
    expect(c).toMatchObject({ provider: 'codex', model: 'default', reason: 'other_provider' });
  });

  it('an unknown author with taken models stays "author unknown"', () => {
    expect(chooseReviewer({ spec: auto, authors: [], taken: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [claude, codex] })).toMatchObject({
      provider: 'codex',
      reason: 'author_unknown',
    });
  });
});
