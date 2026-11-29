import { describe, expect, it } from 'vitest';
import { MAX_PLAN_CHARS, normalizePlan, planFirstSupport, resolvePlanFirst, runPlanDecisionSchema } from './plan-first.ts';

describe('plan-first (PLQ-433)', () => {
  it('turns plan-first on from the run, the conversation or the agent — never off by a run', () => {
    expect(resolvePlanFirst({ requested: true })).toEqual({ planFirst: true, from: 'run' });
    expect(resolvePlanFirst({ requested: false, channelDefault: true })).toEqual({ planFirst: true, from: 'channel' });
    expect(resolvePlanFirst({ requested: 'yes', agentDefault: true })).toEqual({ planFirst: true, from: 'agent' });
    expect(resolvePlanFirst({ requested: false, channelDefault: false, agentDefault: false })).toEqual({ planFirst: false, from: null });
  });

  it('supports only providers that declare a plan mode', () => {
    expect(planFirstSupport({ id: 'claude', name: 'Claude', planMode: true, available: true })).toEqual({ status: 'supported' });
    expect(planFirstSupport({ id: 'codex', name: 'Codex', available: true })).toMatchObject({ status: 'unsupported', reason: expect.stringContaining('Codex nie ma trybu planowania') });
    expect(planFirstSupport({ id: 'claude', planMode: true, available: false }).status).toBe('unsupported');
    expect(planFirstSupport(null).status).toBe('unsupported');
  });

  it('bounds the plan text', () => {
    expect(normalizePlan('  # Plan\r\n- a  ')).toBe('# Plan\n- a');
    expect(normalizePlan('   ')).toBeNull();
    expect(normalizePlan(42)).toBeNull();
    const long = normalizePlan('x'.repeat(MAX_PLAN_CHARS + 500))!;
    expect(long.length).toBeLessThanOrEqual(MAX_PLAN_CHARS);
    expect(long).toContain('plan skrócony');
  });

  it('validates decisions: a revision needs feedback', () => {
    expect(runPlanDecisionSchema.safeParse({ action: 'approve', version: 1 }).success).toBe(true);
    expect(runPlanDecisionSchema.safeParse({ action: 'revise', version: 1, feedback: '  ' }).success).toBe(false);
    expect(runPlanDecisionSchema.safeParse({ action: 'reject', version: 0 }).success).toBe(false);
  });
});
