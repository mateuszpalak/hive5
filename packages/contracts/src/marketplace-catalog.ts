import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { Installation } from './marketplace.ts';
import type { MarketplaceKindV3 } from './channel-templates.ts';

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

export type CatalogManifestView = Record<string, unknown> & { license?: string; homepage?: string };

export interface CatalogItemDetail<M = CatalogManifestView> extends CatalogItemView {
  version: string;
  manifest: M;
  sha256: string;
  entry: string | null;
  content: string | null;
  files: { path: string; size: number; content: string | null }[];
  dependencies: DependencyView[];
  dependents: { kind: CatalogKind; slug: string; version: string }[];
  changelog: ChangelogEntry[];
  changelogSinceInstalled: ChangelogEntry[];
  orgItemId: Id | null;
}

export type PlanAction = 'install' | 'update' | 'keep';

export interface PlanStepView {
  kind: CatalogKind;
  slug: string;
  name: string;
  version: string;
  action: PlanAction;
  fromVersion: string | null;
  requiredBy: { kind: CatalogKind; slug: string } | null;
}

export interface InstallResult {
  installation: InstallationView;
  steps: PlanStepView[];
}

export interface UninstallResult {
  removed: { kind: CatalogKind; slug: string; version: string }[];
}

export const ORG_ITEM_KINDS = ['agent', 'skill', 'workflow', 'automation', 'guideline', 'channel-template'] as const satisfies readonly CatalogKind[];
export type OrgItemKind = (typeof ORG_ITEM_KINDS)[number];

export type OrgItemStatus = 'draft' | 'published';

export interface OrgItemVersion {
  id: Id;
  orgId: Id;
  kind: OrgItemKind;
  slug: string;
  version: string;
  status: OrgItemStatus;
  name: string;
  description: string;
  manifest: JsonObject;
  files: Record<string, string>;
  sha256: string;
  createdBy: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  publishedAt: IsoDate | null;
}

export interface OrgItemSummary {
  kind: OrgItemKind;
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  latestPublished: string | null;
  draft: { id: Id; version: string; updatedAt: IsoDate } | null;
  versions: { id: Id; version: string; status: OrgItemStatus; publishedAt: IsoDate | null }[];
  createdBy: Id | null;
  installedVersion: string | null;
}

export interface OrgItemEditable extends OrgItemVersion {
  entry: string;
  content: string;
  category: string;
  tags: string[];
  icon: string | null;
}
