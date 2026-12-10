import { describe, expect, it } from 'vitest';
import { providerStatusResponseSchema } from './agents-providers.ts';
import { orcaHandoffsResponseSchema, tailscaleStatusSchema } from './runner-integrations.ts';
import { devicesResponseSchema } from './runner-devices.ts';
import { localSessionsResponseSchema, pairingPollResponseSchema } from './runners.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-10T10:00:00.000Z';

const device = {
  id: ID,
  orgId: ID,
  ownerId: ID,
  ownerName: 'Ala',
  name: 'Laptop',
  os: 'linux',
  online: true,
  sharedWith: [],
  createdAt: AT,
  lastSeenAt: AT,
  revokedAt: null,
  runnerVersion: '0.1.0',
  myDevice: true,
  integrations: { herdr: { export: true, import: false } },
  herdr: { export: true, import: false },
  sandbox: { enabled: true, paths: [{ path: '~/data', access: 'read' }] },
  sandboxStatus: { kind: 'bwrap', reason: null },
  providerLogin: true,
};

describe('runner response schemas', () => {
  it('reads a device as the server sends it, and keeps fields a newer server adds', () => {
    const parsed = devicesResponseSchema.parse({ devices: [{ ...device, futureField: 1 }] });
    expect(parsed.devices[0]).toMatchObject({ ...device, futureField: 1 });
  });

  it('a value it does not know does not break the device list', () => {
    const parsed = devicesResponseSchema.parse({
      devices: [{ ...device, integrations: 'broken', sandboxStatus: { kind: 'jail' }, sandbox: { enabled: true, paths: [{ path: '/x', access: 'exec' }] } }],
    });
    expect(parsed.devices[0]!.integrations).toBeUndefined();
    expect(parsed.devices[0]!.sandboxStatus).toEqual({ kind: 'none', reason: null });
    expect(parsed.devices[0]!.sandbox!.paths[0]!.access).toBe('read');
  });

  it('pairing poll results by status', () => {
    expect(pairingPollResponseSchema.parse({ status: 'pending', expiresAt: AT })).toEqual({ status: 'pending', expiresAt: AT });
    expect(pairingPollResponseSchema.parse({ status: 'approved', device, token: 't' }).status).toBe('approved');
    expect(pairingPollResponseSchema.safeParse({ status: 'approved' }).success).toBe(false);
  });

  it('local sessions keep the herdr session name', () => {
    const session = { id: 's1', source: 'herdr', workspace: 'w', paneId: 'p', workspaceId: 'w', tabId: 't', agent: 'claude', title: null, status: 'sleeping', cwd: null, focused: false };
    const parsed = localSessionsResponseSchema.parse({
      devices: [{ deviceId: ID, deviceName: 'Laptop', online: true, available: true, error: null, sessions: [session], updatedAt: AT }],
    });
    expect(parsed.devices[0]!.sessions[0]).toMatchObject({ workspace: 'w', herdrSession: 'w', status: 'unknown' });
  });

  it('tailscale status keeps only the capabilities the client knows', () => {
    expect(tailscaleStatusSchema.parse({ connected: false, installed: true })).toEqual({ connected: false, installed: true });
    const on = tailscaleStatusSchema.parse({
      connected: true,
      installed: true,
      authKind: 'oauth',
      tailnet: '-',
      scopes: ['devices:core:read'],
      capabilities: ['devices:read', 'future'],
      secretReadable: true,
      connectedBy: ID,
      connectedAt: AT,
      updatedAt: AT,
      verifiedAt: null,
    });
    expect(on.connected && on.capabilities).toEqual(['devices:read']);
  });

  it('an Orca handoff with an unknown status reads as expired', () => {
    const handoff = {
      id: ID,
      taskId: ID,
      deviceId: ID,
      deviceName: null,
      userId: ID,
      agent: 'claude',
      repoName: 'hive',
      worktreeName: null,
      branch: null,
      worktreePath: '/w',
      linearIssue: null,
      status: 'archived',
      agentState: null,
      commentId: null,
      createdAt: AT,
      returnedAt: null,
    };
    const parsed = orcaHandoffsResponseSchema.parse({ enabled: true, handoffs: [handoff], devices: [], draft: null });
    expect(parsed.handoffs[0]!.status).toBe('expired');
  });

  it('provider status from the devices', () => {
    const parsed = providerStatusResponseSchema.parse({
      status: {
        provider: 'claude',
        connected: true,
        checkedAt: AT,
        source: 'devices',
        devices: [{ deviceId: ID, name: 'Laptop', online: true, loggedIn: true, account: { email: 'a@b.c' }, checkedAt: AT }],
      },
    });
    expect(parsed.status.devices?.[0]?.loggedIn).toBe(true);
  });
});
