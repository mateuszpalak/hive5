import type { Id, IsoDate, JsonObject } from './primitives.ts';

export const MARKETPLACE_KINDS = ['agent', 'skill', 'app', 'workflow', 'automation', 'guideline', 'provider', 'channel-template'] as const;
export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number];

export interface Installation {
  id: Id;
  orgId: Id;
  kind: MarketplaceKind;
  slug: string;
  version: string;
  enabled: boolean;
  settings: JsonObject;
  installedBy: Id;
  installedAt: IsoDate;
  updatedAt: IsoDate;
}

export interface CatalogItem {
  kind: MarketplaceKind;
  slug: string;
  name: string;
  description: string;
  author: string;
  icon: string | null;
  category: string;
  latestVersion: string;
  versions: string[];
  source: 'builtin' | 'org';
  installed: Installation | null;
  updateAvailable: boolean;
}
