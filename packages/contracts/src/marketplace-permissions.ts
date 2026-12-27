import { roleAtLeast, type OrgRole } from './identity.ts';
import type { Id } from './primitives.ts';
import type { MarketplaceKindV3 } from './channel-templates.ts';
import { isPermanentItem } from './guide.ts';
import { TAILSCALE_APP_SLUG } from './tailscale.ts';

export interface MarketplaceActor {
  id: Id;
  role: OrgRole;
}

export const ADMIN_ONLY_INSTALL_KINDS: readonly MarketplaceKindV3[] = ['provider', 'guideline'];

export const ADMIN_ONLY_MANAGE_KINDS: readonly MarketplaceKindV3[] = ['guideline'];

export const ADMIN_ONLY_ITEMS: readonly { kind: MarketplaceKindV3; slug: string }[] = [{ kind: 'app', slug: TAILSCALE_APP_SLUG }];

export function isAdminOnlyItem(item: { kind: MarketplaceKindV3; slug: string }): boolean {
  return ADMIN_ONLY_INSTALL_KINDS.includes(item.kind) || ADMIN_ONLY_ITEMS.some((i) => i.kind === item.kind && i.slug === item.slug);
}

export function canUpdateInstallation(actor: MarketplaceActor, installation: { kind: MarketplaceKindV3; slug: string; installedBy: Id | null | '' }): boolean {
  if (!canInstallMarketplaceItem(actor.role, installation)) return false;
  return roleAtLeast(actor.role, 'admin') || (!!installation.installedBy && installation.installedBy === actor.id);
}

function isAdminManagedInstallation(installation: { kind?: MarketplaceKindV3; slug?: string }): boolean {
  if (!installation.kind) return false;
  return ADMIN_ONLY_MANAGE_KINDS.includes(installation.kind) || ADMIN_ONLY_ITEMS.some((i) => i.kind === installation.kind && i.slug === installation.slug);
}

export const CREDENTIAL_SETTINGS_KINDS: readonly MarketplaceKindV3[] = ['app', 'provider'];

export function canInstallMarketplaceItem(role: OrgRole, item: { kind: MarketplaceKindV3; slug: string }): boolean {
  return roleAtLeast(role, isAdminOnlyItem(item) ? 'admin' : 'member');
}

export function canManageInstallation(actor: MarketplaceActor, installation: { installedBy: Id | null | ''; kind?: MarketplaceKindV3; slug?: string }): boolean {
  if (installation.kind && installation.slug && isPermanentItem({ kind: installation.kind, slug: installation.slug })) return false;
  if (roleAtLeast(actor.role, 'admin')) return true;
  if (isAdminManagedInstallation(installation)) return false;
  return !!installation.installedBy && installation.installedBy === actor.id;
}

export function canConfigureInstallation(actor: MarketplaceActor, installation: { kind: MarketplaceKindV3; installedBy: Id | null | '' }): boolean {
  if (CREDENTIAL_SETTINGS_KINDS.includes(installation.kind)) return roleAtLeast(actor.role, 'admin');
  return canManageInstallation(actor, installation);
}
