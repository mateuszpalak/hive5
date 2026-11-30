import { describe, expect, it } from 'vitest';
import { createDecisionBodySchema, decisionChoiceOptions, decisionOutcome, parseDurationSeconds, type Decision } from './index.ts';

const base: Decision = {
  id: 'd1',
  orgId: 'o1',
  status: 'pending',
  question: 'Ship it?',
  options: decisionChoiceOptions([]),
  allowFreeText: false,
  context: null,
  channelId: 'c1',
  messageId: 'm1',
  link: '/chat/c1?message=m1',
  addressedTo: null,
  askedBy: { kind: 'user', id: 'u1', name: 'Ala' },
  via: 'token',
  expiresAt: '2026-11-29T10:00:00.000Z',
  createdAt: '2026-11-29T09:00:00.000Z',
  answer: null,
};

describe('decisions (PLQ-432)', () => {
  it('parses durations', () => {
    expect(parseDurationSeconds('90')).toBe(90);
    expect(parseDurationSeconds('30s')).toBe(30);
    expect(parseDurationSeconds('10m')).toBe(600);
    expect(parseDurationSeconds('2H')).toBe(7200);
    expect(parseDurationSeconds('1d')).toBe(86400);
    for (const bad of ['', '0', '-5m', '1.5h', '10 minutes', 'm']) expect(parseDurationSeconds(bad)).toBeNull();
  });

  it('letters the options; no options is a yes / no question', () => {
    expect(decisionChoiceOptions([]).map((o) => `${o.key}:${o.label}`)).toEqual(['A:Yes', 'B:No']);
    expect(
      decisionChoiceOptions([
        { label: 'X', recommended: true },
        { label: 'Y', description: 'd' },
      ]),
    ).toEqual([
      { key: 'A', label: 'X', recommended: true },
      { key: 'B', label: 'Y', description: 'd' },
    ]);
  });

  it('maps a decision to what agents and scripts read', () => {
    expect(decisionOutcome(base)).toEqual({ status: 'pending', decision_id: 'd1', expires_at: base.expiresAt, link: base.link });
    expect(decisionOutcome({ ...base, status: 'expired' })).toEqual({ status: 'timed_out', decision_id: 'd1', expires_at: base.expiresAt });
    expect(decisionOutcome({ ...base, status: 'cancelled' })).toEqual({ status: 'cancelled', decision_id: 'd1' });
    const answer = { key: 'B' as const, label: 'No', text: 'tomorrow', answeredBy: { id: 'u2', name: 'Bob' }, answeredAt: '2026-11-29T09:30:00.000Z' };
    expect(decisionOutcome({ ...base, status: 'answered', answer })).toEqual({
      status: 'answered',
      decision_id: 'd1',
      choice: 'No',
      key: 'B',
      text: 'tomorrow',
      answered_by: { id: 'u2', name: 'Bob' },
      answered_at: answer.answeredAt,
    });
  });

  it('validates the create body', () => {
    expect(createDecisionBodySchema.safeParse({ question: 'X?' }).success).toBe(true);
    expect(createDecisionBodySchema.safeParse({ question: 'X?', options: [{ label: 'A' }] }).success).toBe(false);
    expect(createDecisionBodySchema.safeParse({ question: 'X?', timeoutSeconds: 60, expiresAt: '2026-11-29T10:00:00Z' }).success).toBe(false);
    expect(createDecisionBodySchema.safeParse({ question: 'X?', timeoutSeconds: 5 }).success).toBe(false);
  });
});
