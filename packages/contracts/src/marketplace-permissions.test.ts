import { describe, expect, it } from 'vitest';
import { canConfigureInstallation, canInstallMarketplaceKind, canManageInstallation } from './marketplace-permissions.ts';

const member = { id: 'u-member', role: 'member' as const };
const admin = { id: 'u-admin', role: 'admin' as const };
const owner = { id: 'u-owner', role: 'owner' as const };

describe('Marketplace permissions (D74)', () => {
  it('members install every kind but providers; admins and owners install everything', () => {
    for (const kind of ['agent', 'skill', 'guideline', 'workflow', 'automation', 'channel-template', 'app'] as const) {
      expect(canInstallMarketplaceKind('member', kind), kind).toBe(true);
    }
    expect(canInstallMarketplaceKind('member', 'provider')).toBe(false);
    expect(canInstallMarketplaceKind('admin', 'provider')).toBe(true);
    expect(canInstallMarketplaceKind('owner', 'provider')).toBe(true);
  });

  it('the installer or an admin manages an installation', () => {
    expect(canManageInstallation(member, { installedBy: 'u-member' })).toBe(true);
    expect(canManageInstallation(member, { installedBy: 'u-other' })).toBe(false);
    expect(canManageInstallation(member, { installedBy: null })).toBe(false);
    expect(canManageInstallation(member, { installedBy: '' })).toBe(false);
    expect(canManageInstallation(admin, { installedBy: 'u-other' })).toBe(true);
    expect(canManageInstallation(owner, { installedBy: null })).toBe(true);
  });

  it('app and provider settings stay admin only, even for their installer', () => {
    expect(canConfigureInstallation(member, { kind: 'app', installedBy: 'u-member' })).toBe(false);
    expect(canConfigureInstallation(member, { kind: 'provider', installedBy: 'u-member' })).toBe(false);
    expect(canConfigureInstallation(admin, { kind: 'app', installedBy: 'u-other' })).toBe(true);
    expect(canConfigureInstallation(member, { kind: 'automation', installedBy: 'u-member' })).toBe(true);
    expect(canConfigureInstallation(member, { kind: 'automation', installedBy: 'u-other' })).toBe(false);
  });
});
