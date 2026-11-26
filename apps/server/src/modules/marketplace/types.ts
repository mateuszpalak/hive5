import type { Id, Installation, Json, IsoDate, JsonObject, WorkflowGraph } from '@hive/contracts';
import type { AppContext, AppPlugin, ToolDefinition } from '@hive/plugin-sdk';
import type { CatalogManifest } from './channel-template.ts';
import type { CatalogKind } from './kinds.ts';
import type { PlanAction } from './resolver.ts';

/** Installation as returned by the API: settings without secrets + marketplace metadata. */
export interface InstallationView extends Omit<Installation, 'kind'> {
  /** contract kinds + `channel-template` */
  kind: CatalogKind;
  source: 'builtin' | 'org';
  sha256: string;
  /** false = installed only as a dependency of something else */
  explicit: boolean;
  /** secret setting keys that have a value (values are never returned) */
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
  /** version installed in the org, null = not installed */
  installedVersion: string | null;
  /** exists in the catalog */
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
  /** coming soon providers / listings without code */
  installable: boolean;
  /** app/provider: code available in plugins/ */
  codeAvailable: boolean | null;
}

export interface CatalogItemDetail extends CatalogItemView {
  version: string;
  manifest: CatalogManifest;
  sha256: string;
  /** main content file name (SKILL.md, AGENT.md, workflow.json …) and its text */
  entry: string | null;
  content: string | null;
  files: { path: string; size: number; content: string | null }[];
  dependencies: DependencyView[];
  /** installed items that depend on this one */
  dependents: { kind: CatalogKind; slug: string; version: string }[];
  changelog: { version: string; date?: string; notes: string }[];
  /** changelog entries newer than the installed version */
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

/** User-created item (one version row). */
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

/** Editable view of an org item version (main content without SKILL.md frontmatter). */
export interface OrgItemEditable extends OrgItemVersion {
  entry: string;
  /** main content: SKILL.md body (frontmatter is generated), GUIDELINE.md, workflow.json … */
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
    /** decrypted settings of an installed app/provider (null when not installed) */
    getAppSettings(input: { orgId: Id; slug: string }): Promise<JsonObject | null>;
    /** loaded app plugin + AppContext for an installed & enabled app (throws when unavailable) */
    getAppContext(input: { orgId: Id; slug: string }): Promise<AppHandle>;
    /** tools of an installed app for agents ([] when not installed/disabled/misconfigured) */
    getAppTools(input: { orgId: Id; slug: string }): Promise<ToolDefinition[]>;
    /** run a workflow action node ("github.comment") through the installed app */
    runAppAction(input: { orgId: Id; action: string; input: unknown }): Promise<JsonObject>;
    /** enable / disable an installation (admin action, audited) */
    setEnabled(input: { orgId: Id; kind: CatalogKind; slug: string; enabled: boolean; actingUserId: Id }): Promise<InstallationView>;
    /** merge settings of an installed app/provider; secrets are encrypted, `undefined`/'' clears */
    updateSettings(input: { orgId: Id; kind: CatalogKind; slug: string; patch: Record<string, Json | undefined>; actingUserId: Id }): Promise<InstallationView>;
    /** workflow.json of an installed (or catalog) workflow converted to the contracts graph */
    getWorkflowGraph(input: { orgId: Id; slug: string; version?: string }): Promise<WorkflowGraph | null>;
  }

}
