import type { CatalogItemDetail as ContractCatalogItemDetail, Id, InstallationView, Json, JsonObject, PlanStepView, InstallResult, WorkflowGraph } from '@hive/contracts';
import type { AppContext, AppPlugin, ToolDefinition } from '@hive/plugin-sdk';
import type { CatalogManifest } from './channel-template.ts';
import type { CatalogKind } from './kinds.ts';

export type { CatalogItemView, DependencyView, InstallationView, InstallResult, OrgItemEditable, OrgItemSummary, OrgItemVersion, PlanStepView, UninstallResult } from '@hive/contracts';

export type CatalogItemDetail = ContractCatalogItemDetail<CatalogManifest>;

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
