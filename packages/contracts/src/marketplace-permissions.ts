import { roleAtLeast, type Id, type OrgRole } from './domain.ts';
import type { MarketplaceKindV3 } from './channel-templates.ts';
import { TAILSCALE_APP_SLUG } from './tailscale.ts';

// Who may do what in the Marketplace (D74). One source for the server's route guards and the web's
// visible controls, so a button is shown exactly when the request it sends is allowed.

export interface MarketplaceActor {
  id: Id;
  role: OrgRole;
}

/**
 * Kinds only an admin installs or updates. A provider decides which AI vendor the organization's
 * agents may send work to, an org-wide policy choice, so it stays with the admins.
 */
export const ADMIN_ONLY_INSTALL_KINDS: readonly MarketplaceKindV3[] = ['provider'];

/**
 * Single items only an admin installs, updates, turns on or off or uninstalls, whatever their
 * kind's rule. Tailscale (PLQ-637, D86, D51): installing it switches on the org's tailnet
 * integration and uninstalling it deletes the sealed credentials, both admin decisions (D51).
 */
export const ADMIN_ONLY_ITEMS: readonly { kind: MarketplaceKindV3; slug: string }[] = [{ kind: 'app', slug: TAILSCALE_APP_SLUG }];

/** The item is admin only (its kind or the item itself). */
export function isAdminOnlyItem(item: { kind: MarketplaceKindV3; slug: string }): boolean {
  return ADMIN_ONLY_INSTALL_KINDS.includes(item.kind) || ADMIN_ONLY_ITEMS.some((i) => i.kind === item.kind && i.slug === item.slug);
}

/** Kinds whose installation settings are org-wide credentials (API tokens, webhook secrets). */
export const CREDENTIAL_SETTINGS_KINDS: readonly MarketplaceKindV3[] = ['app', 'provider'];

/** Install or update an item of this kind (members and above; providers: admins). */
export function canInstallMarketplaceKind(role: OrgRole, kind: MarketplaceKindV3): boolean {
  return roleAtLeast(role, ADMIN_ONLY_INSTALL_KINDS.includes(kind) ? 'admin' : 'member');
}

/** Install or update this item (members and above; providers and `ADMIN_ONLY_ITEMS`: admins). */
export function canInstallMarketplaceItem(role: OrgRole, item: { kind: MarketplaceKindV3; slug: string }): boolean {
  return roleAtLeast(role, isAdminOnlyItem(item) ? 'admin' : 'member');
}

/**
 * Uninstall, turn on or off an installation: the person who installed it or an admin. An
 * `ADMIN_ONLY_ITEMS` installation (when the caller names its kind and slug) is admins only.
 */
export function canManageInstallation(actor: MarketplaceActor, installation: { installedBy: Id | null | ''; kind?: MarketplaceKindV3; slug?: string }): boolean {
  if (roleAtLeast(actor.role, 'admin')) return true;
  if (installation.kind && installation.slug && ADMIN_ONLY_ITEMS.some((i) => i.kind === installation.kind && i.slug === installation.slug)) return false;
  return !!installation.installedBy && installation.installedBy === actor.id;
}

/**
 * Read or change an installation's settings. App and provider settings hold org credentials and
 * stay admin only; the other kinds (an automation's project and channel pickers) are the
 * installer's or an admin's.
 */
export function canConfigureInstallation(actor: MarketplaceActor, installation: { kind: MarketplaceKindV3; installedBy: Id | null | '' }): boolean {
  if (CREDENTIAL_SETTINGS_KINDS.includes(installation.kind)) return roleAtLeast(actor.role, 'admin');
  return canManageInstallation(actor, installation);
}
