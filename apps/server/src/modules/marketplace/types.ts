import type { Id, Installation, Json, IsoDate, JsonObject, WorkflowGraph } from '@hive/contracts';
import type { AppContext, AppPlugin, ToolDefinition } from '@hive/plugin-sdk';
import type { CatalogManifest } from './channel-template.ts';
import type { CatalogKind } from './kinds.ts';
import type { PlanAction } from './resolver.ts';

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

export interface DependencyView {
  kind: CatalogKind;
  slug: string;
  range: string;
  name: string | null;
  installedVersion: string | null;
  available: boolean;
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

export interface CatalogItemDetail extends CatalogItemView {
  version: string;
  manifest: CatalogManifest;
  sha256: string;
  entry: string | null;
  content: string | null;
  files: { path: string; size: number; content: string | null }[];
  dependencies: DependencyView[];
  dependents: { kind: CatalogKind; slug: string; version: string }[];
  changelog: { version: string; date?: string; notes: string }[];
  changelogSinceInstalled: { version: string; date?: string; notes: string }[];
  orgItemId: Id | null;
}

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

export interface OrgItemVersion {
  id: Id;
  orgId: Id;
  kind: CatalogKind;
  slug: string;
  version: string;
  status: 'draft' | 'published';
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
  kind: CatalogKind;
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  latestPublished: string | null;
  draft: { id: Id; version: string; updatedAt: IsoDate } | null;
  versions: { id: Id; version: string; status: 'draft' | 'published'; publishedAt: IsoDate | null }[];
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

export interface AppHandle {
  plugin: AppPlugin;
  context: AppContext;
  installation: InstallationView;
}

declare module '@hive/contracts' {
  interface MarketplaceService {
    getItem(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string }): Promise<CatalogItemDetail | null>;
    planInstall(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string }): Promise<PlanStepView[]>;
    update(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id }): Promise<InstallResult>;
    listUpdates(input: { orgId: Id }): Promise<InstallationView[]>;
    getAppSettings(input: { orgId: Id; slug: string }): Promise<JsonObject | null>;
    getAppContext(input: { orgId: Id; slug: string }): Promise<AppHandle>;
    getAppTools(input: { orgId: Id; slug: string }): Promise<ToolDefinition[]>;
    runAppAction(input: { orgId: Id; action: string; input: unknown }): Promise<JsonObject>;
    setEnabled(input: { orgId: Id; kind: CatalogKind; slug: string; enabled: boolean; actingUserId: Id }): Promise<InstallationView>;
    updateSettings(input: { orgId: Id; kind: CatalogKind; slug: string; patch: Record<string, Json | undefined>; actingUserId: Id }): Promise<InstallationView>;
    getWorkflowGraph(input: { orgId: Id; slug: string; version?: string }): Promise<WorkflowGraph | null>;
  }
}
