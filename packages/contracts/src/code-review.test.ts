import { describe, expect, it } from 'vitest';
import { chooseReviewer, reviewerNotice, reviewerSpecsSchema, type ReviewerCandidate } from './code-review.ts';

/** PLQ-540 (D52): "different from the author" and concrete reviewer choices. */

const claude: ReviewerCandidate = { id: 'claude', models: ['sonnet', 'opus', 'haiku'] };
const codex: ReviewerCandidate = { id: 'codex', models: ['default', 'gpt-6.2-sol'] };
const agent = { provider: 'claude', model: 'sonnet' };
const auto = { kind: 'different_from_author' } as const;

describe('chooseReviewer: different from the author', () => {
  it('prefers another provider than every author', () => {
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [claude, codex] });
    expect(c).toMatchObject({ provider: 'codex', model: 'default', reason: 'other_provider', skipped: [] });
  });

  it("keeps the agent's own model when its provider is the other one", () => {
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'codex', model: 'gpt-6.2-sol' }], agent, candidates: [claude, codex] });
    expect(c).toMatchObject({ provider: 'claude', model: 'sonnet', reason: 'other_provider' });
  });

  it('falls back to another model of the same provider when no other provider is usable', () => {
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [claude, { ...codex, skip: { provider: 'codex', why: 'no_account' } }] });
    expect(c).toMatchObject({ provider: 'claude', model: 'opus', reason: 'other_model', skipped: [{ provider: 'codex', why: 'no_account' }] });
  });

  it('a provider at or above 95 % of the limit is skipped, and the skip is reported', () => {
    const skip = { provider: 'codex', why: 'limit' as const, window: '5-hour', usedPercent: 96 };
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [claude, { ...codex, skip }] });
    expect(c).toMatchObject({ provider: 'claude', model: 'opus', reason: 'other_model', skipped: [skip] });
    expect(reviewerNotice(c, { claude: 'Claude', codex: 'Codex' })).toBe(
      'No other provider is available; review with another model of the same provider: Claude opus (the code was written with Claude sonnet). Codex skipped: the limit is at 96% (5-hour).',
    );
  });

  it('uses the same model, with a notice, when it is the only one', () => {
    const only: ReviewerCandidate = { id: 'claude', models: ['sonnet'] };
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [only] });
    expect(c).toMatchObject({ provider: 'claude', model: 'sonnet', reason: 'same_model' });
    expect(reviewerNotice(c)).toBe('Only one model is available; the review uses the same model as the author: claude sonnet.');
  });

  it("an unknown author gets the agent's own model", () => {
    expect(chooseReviewer({ spec: auto, authors: [], agent, candidates: [codex, claude] })).toMatchObject({ provider: 'claude', model: 'sonnet', reason: 'author_unknown' });
  });

  it("nothing usable: the agent's model (the run then blocks on the payer check)", () => {
    const c = chooseReviewer({ spec: auto, authors: [{ provider: 'claude', model: 'sonnet' }], agent, candidates: [{ ...claude, skip: { provider: 'claude', why: 'no_account' } }] });
    expect(c).toMatchObject({ provider: 'claude', model: 'sonnet', reason: 'none_available' });
  });

  it('an unrecorded author model counts as the provider recommended model; authors are deduplicated', () => {
    const c = chooseReviewer({
      spec: auto,
      authors: [
        { provider: 'codex', model: null },
        { provider: 'codex', model: null },
        { provider: 'claude', model: 'sonnet' },
      ],
      agent: { provider: 'codex', model: 'default' },
      candidates: [claude, codex],
    });
    expect(c).toMatchObject({ provider: 'codex', model: 'gpt-6.2-sol', reason: 'other_model' });
    expect(c.authors).toHaveLength(2);
  });
});

describe('chooseReviewer: a concrete reviewer', () => {
  it('is taken as is, without looking at accounts or limits (no silent fallback, D9)', () => {
    const c = chooseReviewer({ spec: { kind: 'model', provider: 'codex' }, authors: [], agent, candidates: [{ ...codex, skip: { provider: 'codex', why: 'limit', usedPercent: 99 } }] });
    expect(c).toMatchObject({ provider: 'codex', model: null, reason: 'model', skipped: [] });
  });
});

describe('reviewerSpecsSchema', () => {
  it('accepts the two kinds and refuses anything else', () => {
    expect(reviewerSpecsSchema.safeParse([{ kind: 'model', provider: 'codex', model: 'gpt-6.2-sol' }]).success).toBe(true);
    expect(reviewerSpecsSchema.safeParse([{ kind: 'different_from_author' }]).success).toBe(true);
    expect(reviewerSpecsSchema.safeParse([{ kind: 'model' }]).success).toBe(false);
    expect(reviewerSpecsSchema.safeParse([{ kind: 'nope' }]).success).toBe(false);
    expect(reviewerSpecsSchema.safeParse(new Array(4).fill({ kind: 'different_from_author' })).success).toBe(false);
  });
});
