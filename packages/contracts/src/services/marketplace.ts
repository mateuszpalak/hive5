import type { CatalogItem, Installation, MarketplaceKind } from '../marketplace.ts';
import type { MarketplaceActor } from '../marketplace-permissions.ts';
import type { Id, JsonObject } from '../primitives.ts';

export interface InstalledItem {
  installation: Installation;
  manifest: JsonObject;
  dir: string;
}

export interface MarketplaceService {
  list(input: { orgId: Id; kind?: MarketplaceKind; query?: string }): Promise<CatalogItem[]>;
  install(input: { orgId: Id; kind: MarketplaceKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<Installation>;
  uninstall(input: { orgId: Id; kind: MarketplaceKind; slug: string; actingUserId: Id }): Promise<void>;
  getInstalled(input: { orgId: Id; kind?: MarketplaceKind }): Promise<Installation[]>;
  getInstalledItem(input: { orgId: Id; kind: MarketplaceKind; slug: string }): Promise<InstalledItem | null>;
}
