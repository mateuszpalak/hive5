import { describe, expect, it } from 'vitest';
import type { CatalogItemView } from '@hive/contracts';
import { ONBOARDING_MAX_AGENTS, offeredTemplates, togglePick } from './OnboardingAgentsStep';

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

  // PLQ-629: an agent the "New agent" dialog made does not install the package; offering it again made @code-reviewer-2
  it('does not offer a template the team already has an agent from', () => {
    const item = (slug: string, extra: Partial<CatalogItemView> = {}) => ({ kind: 'agent', slug, name: slug, installed: null, installable: true, ...extra }) as CatalogItemView;
    const items = [item('code-reviewer'), item('product-discovery'), item('qa-tester'), item('team-digest', { installable: false }), item('bug-triager', { installed: {} as never })];
    const agents = [
      { slug: 'code-reviewer', sourceSlug: null },
      { slug: 'discovery', sourceSlug: 'product-discovery' },
    ];
    expect(offeredTemplates(items, agents).map((i) => i.slug)).toEqual(['qa-tester']);
  });
});
