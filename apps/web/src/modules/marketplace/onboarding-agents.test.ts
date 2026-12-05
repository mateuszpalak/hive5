import { describe, expect, it } from 'vitest';
import { ONBOARDING_MAX_AGENTS, togglePick } from './OnboardingAgentsStep';

describe('onboarding: first agents (D76)', () => {
  it('picks up to three agents and unpicks on a second click', () => {
    expect(ONBOARDING_MAX_AGENTS).toBe(3);
    let picked: string[] = [];
    for (const slug of ['a', 'b', 'c', 'd']) picked = togglePick(picked, slug);
    expect(picked).toEqual(['a', 'b', 'c']);
    picked = togglePick(picked, 'b');
    expect(picked).toEqual(['a', 'c']);
    expect(togglePick(picked, 'd')).toEqual(['a', 'c', 'd']);
  });
});
