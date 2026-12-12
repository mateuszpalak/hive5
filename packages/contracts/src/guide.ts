import type { MarketplaceKindV3 } from './channel-templates.ts';

export const GUIDE_AGENT_SLUG = 'hive5-guide';
export const GUIDE_SKILL_SLUG = 'hive5-product-guide';

export const PERMANENT_ITEMS: readonly { kind: MarketplaceKindV3; slug: string }[] = [
  { kind: 'agent', slug: GUIDE_AGENT_SLUG },
  { kind: 'skill', slug: GUIDE_SKILL_SLUG },
];

export function isPermanentItem(item: { kind: string; slug: string }): boolean {
  return PERMANENT_ITEMS.some((i) => i.kind === item.kind && i.slug === item.slug);
}

export function isGuideAgent(agent: { source: string; sourceSlug?: string | null }): boolean {
  return agent.source === 'marketplace' && agent.sourceSlug === GUIDE_AGENT_SLUG;
}
