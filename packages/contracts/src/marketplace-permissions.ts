import { roleAtLeast, type Id, type OrgRole } from './domain.ts';
import type { MarketplaceKindV3 } from './channel-templates.ts';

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

/** Kinds whose installation settings are org-wide credentials (API tokens, webhook secrets). */
export const CREDENTIAL_SETTINGS_KINDS: readonly MarketplaceKindV3[] = ['app', 'provider'];

/** Install or update an item of this kind (members and above; providers: admins). */
export function canInstallMarketplaceKind(role: OrgRole, kind: MarketplaceKindV3): boolean {
  return roleAtLeast(role, ADMIN_ONLY_INSTALL_KINDS.includes(kind) ? 'admin' : 'member');
}

/** Uninstall, turn on or off an installation: the person who installed it or an admin. */
export function canManageInstallation(actor: MarketplaceActor, installation: { installedBy: Id | null | '' }): boolean {
  return roleAtLeast(actor.role, 'admin') || (!!installation.installedBy && installation.installedBy === actor.id);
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
