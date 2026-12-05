import { describe, expect, it } from 'vitest';
import { completeOnboardingFlowPatch, ONBOARDING_FLOW_VERSION, onboardingFlowOf, onboardingFlowPending, onboardingFlowSchema, reopenOnboardingFlowPatch } from './onboarding-flow.ts';

const NOW = new Date('2026-12-05T10:00:00.000Z');

describe('onboarding flow state (D76)', () => {
  it('is pending for a new account and done once completedAt is set', () => {
    expect(onboardingFlowPending({})).toBe(true);
    expect(onboardingFlowPending({ onboardingFlow: { version: 1 } })).toBe(true);
    expect(onboardingFlowPending({ onboardingFlow: { version: 1, completedAt: NOW.toISOString() } })).toBe(false);
    // migration 034's mark for accounts from before D76
    expect(onboardingFlowPending({ onboardingFlow: { version: 1, completedAt: '2026-12-05 10:00:00.123+00', existing: true } })).toBe(false);
  });

  it('reads an unreadable value as missing (the flow shows)', () => {
    expect(onboardingFlowOf({ onboardingFlow: 'done' } as never)).toBeNull();
    expect(onboardingFlowPending({ onboardingFlow: { completedAt: NOW.toISOString() } } as never)).toBe(true);
  });

  it('completes with the skipped steps in flow order, without duplicates', () => {
    expect(completeOnboardingFlowPatch(['team', 'device', 'team'], NOW)).toEqual({ onboardingFlow: { version: ONBOARDING_FLOW_VERSION, completedAt: NOW.toISOString(), skipped: ['device', 'team'] } });
    expect(completeOnboardingFlowPatch([], NOW)).toEqual({ onboardingFlow: { version: ONBOARDING_FLOW_VERSION, completedAt: NOW.toISOString() } });
  });

  it('reopens without completedAt or the earlier skips', () => {
    const patch = reopenOnboardingFlowPatch(NOW);
    expect(patch).toEqual({ onboardingFlow: { version: ONBOARDING_FLOW_VERSION, reopenedAt: NOW.toISOString() } });
    expect(onboardingFlowPending(patch)).toBe(true);
  });

  it('accepts only skippable steps as skipped (the project step cannot be skipped)', () => {
    expect(onboardingFlowSchema.safeParse({ version: 1, skipped: ['device', 'ai', 'agents', 'team'] }).success).toBe(true);
    expect(onboardingFlowSchema.safeParse({ version: 1, skipped: ['project'] }).success).toBe(false);
    expect(onboardingFlowSchema.safeParse({ version: 1, other: 1 }).success).toBe(false);
  });
});
