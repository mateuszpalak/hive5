import type { CatalogItem, Id, Installation, InstalledItem, Json, MarketplaceActor, MarketplaceService } from '@hive/contracts';
import type { SettingsField } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import type { CatalogIndex, CatalogLoadError } from './catalog.ts';
import type { CatalogKind } from './kinds.ts';
import { createAppRuntime } from './service/apps.ts';
import { createCatalogBrowser } from './service/browse.ts';
import { createMarketplaceDeps } from './service/deps.ts';
import { createInstaller, createUninstaller } from './service/install.ts';
import { createInstallationSettings } from './service/settings.ts';
import { asInstallation, type OrgVersionRow } from './service/views.ts';
import type { CatalogItemView, InstallationView, InstallResult, UninstallResult } from './types.ts';

export { asInstallation, matchesQuery, type InstallationRow } from './service/views.ts';

export type MarketplaceServiceImpl = Omit<MarketplaceService, 'list' | 'install' | 'uninstall' | 'getInstalled' | 'getInstalledItem' | 'update' | 'updateSettings'> & {
  list(input: { orgId: Id; kind?: CatalogKind; query?: string }): Promise<CatalogItem[]>;
  install(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<Installation>;
  uninstall(input: { orgId: Id; kind: CatalogKind; slug: string; actingUserId: Id }): Promise<void>;
  getInstalled(input: { orgId: Id; kind?: CatalogKind }): Promise<Installation[]>;
  getInstalledItem(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<(Omit<InstalledItem, 'installation'> & { installation: InstallationView }) | null>;
  listAll(input: { orgId: Id; kind?: CatalogKind; query?: string }): Promise<CatalogItemView[]>;
  catalog(): Promise<{ index: CatalogIndex; errors: CatalogLoadError[]; loadedAt: string }>;
  reloadCatalog(): Promise<{ items: number; errors: CatalogLoadError[] }>;
  orgIndex(orgId: Id): Promise<CatalogIndex>;
  installWithPlan(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<InstallResult>;
  update(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<InstallResult>;
  uninstallDetailed(input: { orgId: Id; kind: CatalogKind; slug: string; actingUserId: Id; force?: boolean; actor?: MarketplaceActor }): Promise<UninstallResult>;
  installer(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<{ installedBy: Id | null } | null>;
  listInstalled(input: { orgId: Id; kind?: CatalogKind }): Promise<InstallationView[]>;
  setEnabled(input: { orgId: Id; kind: CatalogKind; slug: string; enabled: boolean; actingUserId: Id }): Promise<InstallationView>;
  updateSettings(input: { orgId: Id; kind: CatalogKind; slug: string; patch: Record<string, Json | undefined>; actingUserId: Id; readerId?: Id }): Promise<InstallationView>;
  testConnection(input: { orgId: Id; slug: string }): Promise<{ ok: boolean; message: string }>;
  settingsFields(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<SettingsField[]>;
  orgItemDir(orgId: Id, kind: CatalogKind, slug: string, version: string): string;
  materializeOrgVersion(orgId: Id, row: OrgVersionRow): Promise<string>;
  removeOrgItemFiles(orgId: Id, kind: CatalogKind, slug: string): Promise<void>;
};

export function createMarketplaceService(ctx: ModuleContext): MarketplaceServiceImpl {
  const deps = createMarketplaceDeps(ctx);
  const { catalog, reloadCatalog, orgIndex, orgItemDir, materializeOrgVersion, removeOrgItemFiles } = deps;

  const service: MarketplaceServiceImpl = {
    catalog,
    orgIndex: (orgId) => orgIndex(orgId),
    orgItemDir,
    materializeOrgVersion,
    removeOrgItemFiles,
    reloadCatalog,
    ...createCatalogBrowser(deps),
    ...createInstaller(deps),
    ...createUninstaller(deps),
    ...createInstallationSettings(deps),
    ...createAppRuntime(deps),

    async list({ orgId, kind, query }) {
      const items = await service.listAll({ orgId, ...(kind ? { kind } : {}), ...(query ? { query } : {}) });
      return items;
    },

    async install(input) {
      return asInstallation((await service.installWithPlan(input)).installation);
    },

    async uninstall(input) {
      await service.uninstallDetailed(input);
    },

    async getInstalled({ orgId, kind }) {
      const list = await service.listInstalled({ orgId, ...(kind ? { kind } : {}) });
      return list.map(asInstallation);
    },

    async listUpdates({ orgId }) {
      return (await service.listInstalled({ orgId })).filter((i) => i.updateAvailable);
    },
  };
  return service;
}
