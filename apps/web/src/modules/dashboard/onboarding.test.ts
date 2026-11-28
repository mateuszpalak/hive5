import { describe, expect, it } from 'vitest';
import { currentStep, onboardingPatch, onboardingSteps, repoProjects, shouldShowOnboarding, wroteToAgent } from './onboarding';

/** U7 — „Pierwsze kroki”: every step ticks from real state. */

const facts = { claudeConnected: false, agents: 0, wroteToAgent: false, members: 1, repoProjects: 0 };

describe('onboarding steps', () => {
  it('five steps in order, the first open one is current', () => {
    const steps = onboardingSteps(facts);
    expect(steps.map((s) => s.id)).toEqual(['claude', 'agent', 'dm', 'team', 'repo']);
    expect(currentStep(steps)?.id).toBe('claude');
    const later = onboardingSteps({ ...facts, claudeConnected: true, agents: 5 });
    expect(currentStep(later)?.id).toBe('dm');
    expect(currentStep(onboardingSteps({ claudeConnected: true, agents: 1, wroteToAgent: true, members: 3, repoProjects: 1 }))).toBeNull();
  });

  it('„Napisz do agenta”: one of my DMs with an agent has messages', () => {
    const agents = [{ id: 'a1' }];
    expect(wroteToAgent([{ kind: 'dm', lastMessageAt: null, members: [{ kind: 'agent', id: 'a1' }] }], agents)).toBe(false);
    expect(wroteToAgent([{ kind: 'dm', lastMessageAt: '2026-11-28', members: [{ kind: 'agent', id: 'a1' }] }], agents)).toBe(true);
    expect(wroteToAgent([{ kind: 'public', lastMessageAt: '2026-11-28', members: [{ kind: 'agent', id: 'a1' }] }], agents)).toBe(false);
    expect(wroteToAgent([{ kind: 'dm', lastMessageAt: '2026-11-28', members: [{ kind: 'user', id: 'u2' }] }], agents)).toBe(false);
  });

  it('only projects with a GitHub repository count', () => {
    expect(repoProjects([{ settings: {} }, { settings: { githubRepo: ' ' } }, { settings: { githubRepo: 'acme/app' } }])).toBe(1);
  });

  it('new accounts see it until hidden or done; the account menu brings it back', () => {
    const now = new Date('2026-11-28T12:00:00Z');
    const fresh = '2026-11-20T12:00:00Z';
    const old = '2026-01-01T12:00:00Z';
    expect(shouldShowOnboarding({ state: {}, userCreatedAt: fresh, complete: false, now })).toBe(true);
    expect(shouldShowOnboarding({ state: {}, userCreatedAt: old, complete: false, now })).toBe(false);
    expect(shouldShowOnboarding({ state: {}, userCreatedAt: fresh, complete: true, now })).toBe(false);
    expect(shouldShowOnboarding({ state: { dismissed: true }, userCreatedAt: fresh, complete: false, now })).toBe(false);
    expect(shouldShowOnboarding({ state: { resumed: true }, userCreatedAt: old, complete: true, now })).toBe(true);
  });

  it('the settings patch is per org', () => {
    expect(onboardingPatch({ onboarding: { o1: { dismissed: true } } }, 'o2', { resumed: true })).toEqual({ onboarding: { o1: { dismissed: true }, o2: { resumed: true } } });
  });
});
