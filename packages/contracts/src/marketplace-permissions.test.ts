import { describe, expect, it } from 'vitest';
import { canConfigureInstallation, canInstallMarketplaceItem, canManageInstallation, canUpdateInstallation, isAdminOnlyItem } from './marketplace-permissions.ts';

const member = { id: 'u-member', role: 'member' as const };
const admin = { id: 'u-admin', role: 'admin' as const };
const owner = { id: 'u-owner', role: 'owner' as const };

describe('Marketplace permissions (D74)', () => {
  it('members install every kind but providers and guidelines; admins and owners install everything', () => {
    for (const kind of ['agent', 'skill', 'workflow', 'automation', 'channel-template', 'app'] as const) {
      expect(canInstallMarketplaceItem('member', { kind, slug: 'example' }), kind).toBe(true);
    }
    expect(canInstallMarketplaceItem('member', { kind: 'provider', slug: 'example' })).toBe(false);
    expect(canInstallMarketplaceItem('admin', { kind: 'provider', slug: 'example' })).toBe(true);
    expect(canInstallMarketplaceItem('owner', { kind: 'provider', slug: 'example' })).toBe(true);
  });

  it('guidelines are mandatory for the whole organization, so only admins install, turn on or uninstall them', () => {
    const guideline = { kind: 'guideline', slug: 'house-rules' } as const;
    expect(isAdminOnlyItem(guideline)).toBe(true);
    expect(canInstallMarketplaceItem('member', guideline)).toBe(false);
    expect(canInstallMarketplaceItem('admin', guideline)).toBe(true);
    expect(canManageInstallation(member, { ...guideline, installedBy: 'u-member' })).toBe(false);
    expect(canManageInstallation(member, { kind: 'guideline', installedBy: 'u-member' })).toBe(false);
    expect(canConfigureInstallation(member, { kind: 'guideline', installedBy: 'u-member' })).toBe(false);
    expect(canManageInstallation(admin, { ...guideline, installedBy: 'u-member' })).toBe(true);
  });

  it('the installer or an admin manages an installation', () => {
    expect(canManageInstallation(member, { installedBy: 'u-member' })).toBe(true);
    expect(canManageInstallation(member, { installedBy: 'u-other' })).toBe(false);
    expect(canManageInstallation(member, { installedBy: null })).toBe(false);
    expect(canManageInstallation(member, { installedBy: '' })).toBe(false);
    expect(canManageInstallation(admin, { installedBy: 'u-other' })).toBe(true);
    expect(canManageInstallation(owner, { installedBy: null })).toBe(true);
  });

  it('the installer or an admin updates an installation (D153)', () => {
    const skill = { kind: 'skill', slug: 'notes' } as const;
    expect(canUpdateInstallation(member, { ...skill, installedBy: 'u-member' })).toBe(true);
    expect(canUpdateInstallation(member, { ...skill, installedBy: 'u-other' })).toBe(false);
    expect(canUpdateInstallation(member, { ...skill, installedBy: null })).toBe(false);
    expect(canUpdateInstallation(admin, { ...skill, installedBy: 'u-other' })).toBe(true);
    expect(canUpdateInstallation(member, { kind: 'provider', slug: 'claude', installedBy: 'u-member' })).toBe(false);
    expect(canUpdateInstallation(member, { kind: 'guideline', slug: 'go', installedBy: 'u-member' })).toBe(false);
  });

  it('app and provider settings stay admin only, even for their installer', () => {
    expect(canConfigureInstallation(member, { kind: 'app', installedBy: 'u-member' })).toBe(false);
    expect(canConfigureInstallation(member, { kind: 'provider', installedBy: 'u-member' })).toBe(false);
    expect(canConfigureInstallation(admin, { kind: 'app', installedBy: 'u-other' })).toBe(true);
    expect(canConfigureInstallation(member, { kind: 'automation', installedBy: 'u-member' })).toBe(true);
    expect(canConfigureInstallation(member, { kind: 'automation', installedBy: 'u-other' })).toBe(false);
  });

  it('Tailscale is admin only: install, turn off and uninstall (PLQ-637, D86, D51)', () => {
    const tailscale = { kind: 'app', slug: 'tailscale' } as const;
    expect(isAdminOnlyItem(tailscale)).toBe(true);
    expect(isAdminOnlyItem({ kind: 'app', slug: 'github' })).toBe(false);
    expect(isAdminOnlyItem({ kind: 'provider', slug: 'claude' })).toBe(true);
    expect(canInstallMarketplaceItem('member', tailscale)).toBe(false);
    expect(canInstallMarketplaceItem('admin', tailscale)).toBe(true);
    expect(canInstallMarketplaceItem('owner', tailscale)).toBe(true);
    expect(canInstallMarketplaceItem('member', { kind: 'app', slug: 'github' })).toBe(true);
    expect(canManageInstallation(member, { ...tailscale, installedBy: 'u-member' })).toBe(false);
    expect(canManageInstallation(admin, { ...tailscale, installedBy: 'u-other' })).toBe(true);
    expect(canManageInstallation(member, { kind: 'app', slug: 'github', installedBy: 'u-member' })).toBe(true);
  });
});
