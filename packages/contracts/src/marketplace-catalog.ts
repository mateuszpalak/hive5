import type { Installation } from './domain.ts';
import type { MarketplaceKindV3 } from './channel-templates.ts';

// Catalog views of /api/marketplace as the web reads them (the marketplace module, and the agents
// module's „Nowy agent” gallery). Mirrors apps/server/src/modules/marketplace/types.ts.

/** Kinds the marketplace handles: the contract kinds + v3 `channel-template` (PLAN §15.1 p.10). */
export type CatalogKind = MarketplaceKindV3;

export interface InstallationView extends Omit<Installation, 'kind'> {
  kind: CatalogKind;
  source: 'builtin' | 'org';
  sha256: string;
  explicit: boolean;
  secretsSet: string[];
  name: string;
  icon: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
}

export interface CatalogItemView {
  kind: CatalogKind;
  slug: string;
  name: string;
  description: string;
  author: string;
  icon: string | null;
  category: string;
  tags: string[];
  latestVersion: string;
  versions: string[];
  source: 'builtin' | 'org';
  installed: InstallationView | null;
  updateAvailable: boolean;
  installable: boolean;
  codeAvailable: boolean | null;
}

export interface ChangelogEntry {
  version: string;
  date?: string;
  notes: string;
}

export interface DependencyView {
  kind: CatalogKind;
  slug: string;
  range: string;
  name: string | null;
  installedVersion: string | null;
  available: boolean;
}

export interface CatalogItemDetail extends CatalogItemView {
  version: string;
  manifest: Record<string, unknown> & { license?: string; homepage?: string };
  sha256: string;
  entry: string | null;
  content: string | null;
  files: { path: string; size: number; content: string | null }[];
  dependencies: DependencyView[];
  dependents: { kind: CatalogKind; slug: string; version: string }[];
  changelog: ChangelogEntry[];
  changelogSinceInstalled: ChangelogEntry[];
  orgItemId: string | null;
}
