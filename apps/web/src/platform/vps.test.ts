import { describe, expect, it } from 'vitest';
import { PlatformCommandError, commandErrorMessage, platform } from './index';
import { runnerInstallArgsSchema } from '@hive/contracts';
import { PlatformVps, VPS_ERROR_CODES, VPS_INSTALL_EVENT, tailscaleStatusSchema, vpsErrorCode, vpsInstallArgsSchema, vpsInstallEventSchema, vpsProbeSchema } from './vps';

const FP = 'SHA256:xshdFgDr+Ud1NdHwiwsAhbfQmP3FOC2L/7PUIuiYrec';
const TOKEN = 'hive_rpt_AbCdEf0123456789_-xyz';

const probe = {
  target: 'root@vps.example.com',
  hostPattern: 'vps.example.com',
  keys: [{ keyType: 'ssh-ed25519', fingerprint: FP }],
  trusted: true,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'failed', code: 'authFailed', message: 'Permission denied (publickey).' },
};

const ok = <T>(data: T) => ({ status: 'ok' as const, data });

describe('platform.vps schemas', () => {
  it('accepts what the desktop app sends', () => {
    expect(vpsProbeSchema.parse(probe).login).toEqual({ state: 'failed', code: 'authFailed', message: 'Permission denied (publickey).' });
    const status = {
      installed: true,
      running: true,
      loggedIn: true,
      backendState: 'Running',
      tailnet: 'example.github',
      magicDnsSuffix: 'example-b.ts.net',
      selfNode: { name: 'laptop', dnsName: 'laptop.example-b.ts.net', ips: ['100.64.0.1'], os: 'macOS', online: true, tags: [] },
      peers: [{ name: 'vps-1', dnsName: null, ips: [], os: 'linux', online: false, tags: ['tag:server'] }],
      detail: null,
    };
    expect(tailscaleStatusSchema.parse(status).peers[0]?.name).toBe('vps-1');
    expect(vpsInstallEventSchema.parse({ type: 'step', installId: 'i', step: 'download' })).toEqual({ type: 'step', installId: 'i', step: 'download' });
    expect(vpsInstallEventSchema.safeParse({ type: 'line', installId: 'i', stream: 'stdout', text: 'x' }).success).toBe(true);
  });

  it('rejects other shapes and unknown codes', () => {
    expect(vpsProbeSchema.safeParse({ ...probe, keys: [] }).success).toBe(false);
    expect(vpsProbeSchema.safeParse({ ...probe, keys: [{ keyType: 'ssh-ed25519', fingerprint: 'MD5:aa' }] }).success).toBe(false);
    expect(vpsProbeSchema.safeParse({ ...probe, login: { state: 'failed', code: 'nope', message: '' } }).success).toBe(false);
    expect(vpsInstallEventSchema.safeParse({ type: 'step', installId: 'i', step: 'reboot' }).success).toBe(false);
    expect(tailscaleStatusSchema.safeParse({ installed: true }).success).toBe(false);
    expect(VPS_ERROR_CODES).toContain('sudoPasswordRequired');
  });

  it('checks install args with the runner-install contract (PLQ-532) plus installDeps (PLQ-584)', () => {
    expect(Object.keys(vpsInstallArgsSchema.shape).sort()).toEqual([...Object.keys(runnerInstallArgsSchema.shape), 'installDeps'].sort());
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'https://hive.example.com', pairingToken: TOKEN, installDeps: true }).success).toBe(true);
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'https://hive.example.com', pairingToken: TOKEN, installDeps: 'yes' }).success).toBe(false);
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'https://hive.example.com', pairingToken: TOKEN }).success).toBe(true);
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'http://100.101.1.2:3000', pairingToken: TOKEN, name: 'vps 1', tailscaleAuthKey: 'tskey-auth-kAbc123CNTRL-x' }).success).toBe(true);
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'http://hive.example-b.ts.net', pairingToken: TOKEN }).success).toBe(true);
    // http to a private host is fine for the contract; Rust refuses http to a public host
    expect(vpsInstallArgsSchema.safeParse({ serverUrl: 'http://hive:3560', pairingToken: TOKEN }).success).toBe(true);
    for (const bad of [
      { serverUrl: 'ftp://hive.example.com', pairingToken: TOKEN },
      { serverUrl: 'https://hive.example.com/?x=1', pairingToken: TOKEN },
      { serverUrl: 'https://hive.example.com', pairingToken: 'hive_rpt_short' },
      { serverUrl: 'https://hive.example.com', pairingToken: TOKEN, name: "it's" },
      { serverUrl: 'https://hive.example.com', pairingToken: TOKEN, tailscaleAuthKey: 'tskey-api-abcdefghij' },
      { serverUrl: 'https://hive.example.com', pairingToken: TOKEN, command: 'id' },
    ]) {
      expect(vpsInstallArgsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('platform.vps', () => {
  it('is unavailable in the browser', async () => {
    expect(platform.vps.available).toBe(false);
    const err = await platform.vps.tailscaleStatus().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlatformCommandError);
    expect((err as PlatformCommandError).kind).toBe('Unsupported');
    const off = await platform.vps.onInstallEvent(() => {});
    off();
  });

  it('calls the typed commands, validates replies and events, and exposes error codes', async () => {
    const calls: { cmd: string; args: unknown[] }[] = [];
    const record =
      (cmd: string, result: unknown) =>
      async (...args: unknown[]) => {
        calls.push({ cmd, args });
        return result;
      };
    let listener: ((payload: unknown) => void) | null = null;
    const vps = new PlatformVps(true, {
      commands: async () =>
        ({
          vpsProbe: record('vpsProbe', ok(probe)),
          vpsTrustHost: record('vpsTrustHost', ok({ keyType: 'ssh-ed25519', fingerprint: FP })),
          vpsInstallRunner: record('vpsInstallRunner', {
            status: 'error',
            error: { kind: 'Vps', code: 'sudoPasswordRequired', message: 'sudo: a password is required' },
          }),
          vpsInstallCancel: record('vpsInstallCancel', ok(true)),
          tailscaleStatus: record('tailscaleStatus', ok({ installed: false })),
        }) as never,
      listen: (async (event: string, handler: (payload: unknown) => void) => {
        expect(event).toBe(VPS_INSTALL_EVENT);
        listener = handler;
        return () => {};
      }) as never,
    });

    expect((await vps.probe('root@vps.example.com')).trusted).toBe(true);
    expect(calls.at(-1)).toEqual({ cmd: 'vpsProbe', args: ['root@vps.example.com'] });
    expect((await vps.trustHost('root@vps.example.com', FP)).fingerprint).toBe(FP);
    expect(calls.at(-1)).toEqual({ cmd: 'vpsTrustHost', args: ['root@vps.example.com', FP] });

    // checked before anything reaches Rust
    await expect(vps.probe('-oProxyCommand=x')).rejects.toBeInstanceOf(PlatformCommandError);
    await expect(vps.probe('host name')).rejects.toBeInstanceOf(PlatformCommandError);
    await expect(vps.trustHost('vps.example.com', 'SHA256:short')).rejects.toBeInstanceOf(PlatformCommandError);
    const badArgs = await vps.installRunner('vps.example.com', 'i1', { serverUrl: 'ftp://example.com', pairingToken: TOKEN }).catch((e: unknown) => e);
    expect(vpsErrorCode(badArgs)).toBe('invalidArgs');
    expect(calls.map((c) => c.cmd)).toEqual(['vpsProbe', 'vpsTrustHost']);

    const events: unknown[] = [];
    await vps.onInstallEvent((e) => events.push(e));
    const err = await vps.installRunner('vps.example.com', 'i1', { serverUrl: 'https://hive.example.com', pairingToken: TOKEN }).catch((e: unknown) => e);
    expect(calls.at(-1)).toEqual({ cmd: 'vpsInstallRunner', args: ['vps.example.com', 'i1', { serverUrl: 'https://hive.example.com', pairingToken: TOKEN }] });
    expect(vpsErrorCode(err)).toBe('sudoPasswordRequired');
    expect((err as Error).message).toBe(commandErrorMessage({ kind: 'Vps', code: 'sudoPasswordRequired', message: '' }));
    expect((err as Error).message).toMatch(/sudo/);

    const emit = listener as ((payload: unknown) => void) | null;
    emit?.({ type: 'step', installId: 'i1', step: 'runner' });
    emit?.({ type: 'line', installId: 'i1', stream: 'stderr', text: 'hive5: done' });
    emit?.({ type: 'bogus' });
    expect(events).toEqual([
      { type: 'step', installId: 'i1', step: 'runner' },
      { type: 'line', installId: 'i1', stream: 'stderr', text: 'hive5: done' },
    ]);

    expect(await vps.cancelInstall('i1')).toBe(true);
    const protocol = await vps.tailscaleStatus().catch((e: unknown) => e);
    expect((protocol as PlatformCommandError).kind).toBe('Protocol');
  });

  it('reads a setup token over SSH (PLQ-585): checks the host and directory first, and never echoes a bad reply', async () => {
    const SETUP = 'hive_setup_0123456789abcdef0123456789abcdef';
    let reply: unknown = ok(SETUP);
    const calls: unknown[][] = [];
    const vps = new PlatformVps(true, {
      commands: async () =>
        ({
          vpsReadSetupToken: async (...args: unknown[]) => {
            calls.push(args);
            return reply;
          },
        }) as never,
    });
    expect(await vps.readSetupToken('admin@hive.example.com', '  ')).toBe(SETUP);
    expect(await vps.readSetupToken('admin@hive.example.com', '/home/alice/hive5')).toBe(SETUP);
    expect(calls).toEqual([
      ['admin@hive.example.com', null],
      ['admin@hive.example.com', '/home/alice/hive5'],
    ]);
    for (const dir of ['relative', '/opt/../etc', '/opt/$(id)', '/opt/a b']) {
      expect(vpsErrorCode(await vps.readSetupToken('admin@hive.example.com', dir).catch((e: unknown) => e))).toBe('invalidArgs');
    }
    await expect(vps.readSetupToken('-oProxyCommand=x')).rejects.toBeInstanceOf(PlatformCommandError);
    expect(calls).toHaveLength(2);

    reply = ok('hive_rpt_not_a_setup_token_but_secret');
    const bad = (await vps.readSetupToken('admin@hive.example.com').catch((e: unknown) => e)) as PlatformCommandError;
    expect(bad.kind).toBe('Protocol');
    expect(bad.message).not.toContain('hive_rpt_');

    reply = { status: 'error', error: { kind: 'Vps', code: 'alreadySetUp', message: 'already has its first admin' } };
    expect(vpsErrorCode(await vps.readSetupToken('admin@hive.example.com').catch((e: unknown) => e))).toBe('alreadySetUp');

    const browser = await new PlatformVps(false).readSetupToken('admin@hive.example.com').catch((e: unknown) => e);
    expect((browser as PlatformCommandError).kind).toBe('Unsupported');
  });

  it('has a message for every error code', () => {
    for (const code of VPS_ERROR_CODES) {
      const text = commandErrorMessage({ kind: 'Vps', code, message: 'detail' });
      expect(text.length).toBeGreaterThan(5);
    }
  });
});
