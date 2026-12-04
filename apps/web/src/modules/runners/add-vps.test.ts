import { describe, expect, it, vi } from 'vitest';
import type { RunnerInstallCommandResponse } from '@hive/contracts';
import type { VpsProbe } from '@/shell';

vi.mock('@/shell', async () => {
  const platform = await vi.importActual<typeof import('@/platform')>('@/platform');
  return { vpsHostSchema: platform.vpsHostSchema };
});

const { addVpsReducer, commandReusable, deviceNameFrom, installCommandBody, installSteps, LOG_LINES, pairedDevice, sshAddressFor, stepState, tokenProblem, validatePick, vpsCandidates } =
  await import('./add-vps');
type State = import('./add-vps').AddVpsState;

const FP = `SHA256:${'A'.repeat(43)}`;
const FP2 = `SHA256:${'B'.repeat(43)}`;
const probe = (over: Partial<VpsProbe> = {}): VpsProbe => ({
  target: 'root@vps-1',
  hostPattern: 'vps-1',
  keys: [
    { keyType: 'ssh-ed25519', fingerprint: FP },
    { keyType: 'ecdsa-sha2-nistp256', fingerprint: FP2 },
  ],
  trusted: false,
  trustedByUserFile: false,
  keyChanged: false,
  login: { state: 'notChecked' },
  ...over,
});
const install = (expiresInMs = 15 * 60_000, authKey = false): RunnerInstallCommandResponse => ({
  command: 'curl -fsSL https://hive5.run/runner.sh | sudo HIVE5_PAIRING_TOKEN=hive_rpt_x sh -s -- --server https://hive.example.com',
  args: { serverUrl: 'https://hive.example.com', pairingToken: 'hive_rpt_AbCdEf0123456789xyz', ...(authKey ? { tailscaleAuthKey: 'tskey-auth-abcdefgh123' } : {}) },
  scriptUrl: 'https://hive5.run/runner.sh',
  pairingToken: {
    id: 'tok-1',
    scope: 'runner',
    name: null,
    useAsMyDevice: false,
    createdBy: 'u1',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    usedAt: null,
    deviceId: null,
    status: 'active',
  } as RunnerInstallCommandResponse['pairingToken'],
  tailscaleAuthKey: null,
});

const run = (events: Parameters<typeof addVpsReducer>[1][], from: State = { kind: 'pick' }) => events.reduce(addVpsReducer, from);

describe('Add VPS state machine (PLQ-534)', () => {
  it('desktop: probe, explicit key choice, trust, login check, install, wait', () => {
    let s = run([{ type: 'connect', host: 'root@vps-1' }]);
    expect(s).toEqual({ kind: 'probing', host: 'root@vps-1', afterTrust: false });
    s = addVpsReducer(s, { type: 'probed', probe: probe() });
    expect(s.kind).toBe('confirmKey');
    // nothing is trusted until the person picks one of the offered keys
    expect(addVpsReducer(s, { type: 'confirmKey', fingerprint: `SHA256:${'C'.repeat(43)}` })).toBe(s);
    s = addVpsReducer(s, { type: 'confirmKey', fingerprint: FP2 });
    expect(s).toMatchObject({ kind: 'trusting', fingerprint: FP2 });
    s = addVpsReducer(s, { type: 'trusted' });
    expect(s).toEqual({ kind: 'probing', host: 'root@vps-1', afterTrust: true });
    s = addVpsReducer(s, { type: 'probed', probe: probe({ trusted: true, login: { state: 'ok' } }) });
    expect(s).toEqual({ kind: 'minting', host: 'root@vps-1' });
    s = addVpsReducer(s, { type: 'minted', install: install(), installId: 'i1' });
    expect(s).toMatchObject({ kind: 'installing', installId: 'i1', step: null, lines: [] });
    s = addVpsReducer(s, { type: 'installEvent', event: { type: 'step', installId: 'i1', step: 'download' } });
    s = addVpsReducer(s, { type: 'installEvent', event: { type: 'line', installId: 'i1', stream: 'stdout', text: 'Hive5: installing' } });
    // events of another install are ignored
    s = addVpsReducer(s, { type: 'installEvent', event: { type: 'step', installId: 'other', step: 'done' } });
    expect(s).toMatchObject({ step: 'download', lines: ['Hive5: installing'] });
    s = addVpsReducer(s, { type: 'installed' });
    expect(s.kind).toBe('waiting');
  });

  it('skips the key step for a host that is trusted already and reports a refused login', () => {
    const s = run([
      { type: 'connect', host: 'vps-1' },
      { type: 'probed', probe: probe({ trustedByUserFile: true, login: { state: 'failed', code: 'authFailed', message: 'Permission denied (publickey).' } }) },
    ]);
    expect(s).toMatchObject({ kind: 'problem', host: 'vps-1', problem: { code: 'authFailed', raw: true } });
  });

  it('never trusts a key after a trust that did not stick', () => {
    const s = run([{ type: 'probed', probe: probe() }], { kind: 'probing', host: 'vps-1', afterTrust: true });
    expect(s).toMatchObject({ kind: 'problem', problem: { code: 'hostKeyMismatch' } });
  });

  it('falls back to the same command while its token cannot have been used, a new one otherwise', () => {
    const installing: State = { kind: 'installing', host: 'vps-1', installId: 'i1', install: install(), step: 'check', lines: [], cancelling: false };
    const sudo = run([{ type: 'failed', problem: { code: 'sudoPasswordRequired', message: 'sudo needs a password' } }, { type: 'wantCommand' }], installing);
    expect(sudo).toMatchObject({ kind: 'command', reason: { code: 'sudoPasswordRequired' } });
    const failed = run([{ type: 'failed', problem: { code: 'installFailed', message: 'boom' } }, { type: 'wantCommand' }], installing);
    expect(failed).toEqual({ kind: 'minting', host: null });
    const rejected = run([{ type: 'failed', problem: { code: 'pairingTokenRejected', message: 'x' } }, { type: 'wantCommand' }], installing);
    expect(rejected.kind).toBe('minting');
    // a command that is about to expire is not shown again
    expect(commandReusable(install(30_000), null)).toBe(false);
    expect(commandReusable(install(), null)).toBe(true);
    expect(commandReusable(install(), { code: 'cancelled', message: '' })).toBe(false);
    expect(commandReusable(null, null)).toBe(false);
  });

  it('browser path: the command, then waiting', () => {
    let s = run([{ type: 'wantCommand' }]);
    expect(s).toEqual({ kind: 'minting', host: null });
    s = addVpsReducer(s, { type: 'minted', install: install(), installId: 'unused' });
    expect(s).toMatchObject({ kind: 'command', reason: null });
    expect(addVpsReducer(s, { type: 'wantCommand' })).toEqual({ kind: 'minting', host: null });
    expect(addVpsReducer(s, { type: 'commandRun' }).kind).toBe('waiting');
  });

  it('cancel marks the install; back never leaves a running step', () => {
    const installing: State = { kind: 'installing', host: 'vps-1', installId: 'i1', install: install(), step: 'runner', lines: [], cancelling: false };
    expect(addVpsReducer(installing, { type: 'cancel' })).toMatchObject({ cancelling: true });
    expect(addVpsReducer(installing, { type: 'back' })).toBe(installing);
    expect(addVpsReducer({ kind: 'problem', problem: { code: 'cancelled', message: '' }, host: 'vps-1', install: null }, { type: 'back' })).toEqual({ kind: 'pick' });
  });

  it('keeps a bounded log tail', () => {
    let s: State = { kind: 'installing', host: 'h', installId: 'i', install: install(), step: null, lines: [], cancelling: false };
    for (let i = 0; i < LOG_LINES + 5; i++) s = addVpsReducer(s, { type: 'installEvent', event: { type: 'line', installId: 'i', stream: 'stderr', text: `l${i}` } });
    expect(s.kind === 'installing' && s.lines.length).toBe(LOG_LINES);
    expect(s.kind === 'installing' && s.lines.at(-1)).toBe(`l${LOG_LINES + 4}`);
  });
});

describe('Add VPS helpers', () => {
  it('lists tailnet machines once, Linux and online first', () => {
    const list = vpsCandidates(
      [
        { name: 'mac', dnsName: 'mac.example-c.ts.net.', ips: ['100.64.0.2'], os: 'macOS', online: true, tags: [] },
        { name: 'vps-1', dnsName: 'vps-1.example-c.ts.net.', ips: ['100.64.0.3'], os: 'linux', online: false, tags: ['tag:hive5-runner'] },
      ],
      [
        { id: 'n1', name: 'vps-1', magicDnsName: 'vps-1.example-c.ts.net', hostname: 'vps-1', addresses: ['100.64.0.3'], os: 'linux', online: true, lastSeen: null, tags: [], authorized: true },
        { id: 'n2', name: 'vps-2', magicDnsName: null, hostname: null, addresses: ['100.64.0.4'], os: 'linux', online: true, lastSeen: null, tags: [], authorized: true },
      ],
    );
    expect(list.map((c) => c.host)).toEqual(['100.64.0.4', 'vps-1.example-c.ts.net', 'mac.example-c.ts.net']);
  });

  it('builds the SSH address, the device name and the request body', () => {
    expect(sshAddressFor('ubuntu@old', 'vps-1.example-c.ts.net')).toBe('ubuntu@vps-1.example-c.ts.net');
    expect(sshAddressFor('', 'vps-1')).toBe('vps-1');
    expect(deviceNameFrom('vps 1 (prod)')).toBe('vps 1 -prod-');
    expect(deviceNameFrom('    ')).toBe('');
    const form = { host: 'root@vps-1', name: ' vps 1 ', serverUrl: 'http://hive:3560/', joinTailnet: true };
    expect(installCommandBody(form, true)).toEqual({ useAsMyDevice: true, name: 'vps 1', serverUrl: 'http://hive:3560', tailscale: {} });
    expect(installCommandBody(form, false)).toEqual({ useAsMyDevice: true, name: 'vps 1', serverUrl: 'http://hive:3560' });
    expect(installCommandBody({ host: '', name: '', serverUrl: '', joinTailnet: false }, true)).toEqual({ useAsMyDevice: true });
  });

  it('validates the first step like the contract and Rust', () => {
    expect(validatePick({ host: 'root@vps-1:2222', name: '', serverUrl: '', joinTailnet: false }, true)).toEqual({});
    expect(validatePick({ host: '', name: '', serverUrl: '', joinTailnet: false }, false)).toEqual({});
    expect(validatePick({ host: '-oProxyCommand=x', name: "it's", serverUrl: 'ftp://x', joinTailnet: false }, true)).toEqual({ host: 'invalid', name: 'invalid', serverUrl: 'invalid' });
  });

  it('steps and their state', () => {
    expect(installSteps(false)).not.toContain('tailscale');
    const steps = installSteps(true);
    expect(stepState(steps, 'check', 'tailscale')).toBe('done');
    expect(stepState(steps, 'tailscale', 'tailscale')).toBe('current');
    expect(stepState(steps, 'runner', 'tailscale')).toBe('pending');
    expect(stepState(steps, 'runner', 'done')).toBe('done');
    expect(stepState(steps, 'connect', null)).toBe('pending');
  });

  it('finds the device the token created', () => {
    const d = { id: 'd1', name: 'vps-1', online: true } as never;
    expect(pairedDevice({ deviceId: 'd1' } as never, [d])).toBe(d);
    expect(pairedDevice({ deviceId: null } as never, [d])).toBeNull();
    expect(pairedDevice(undefined, [d])).toBeNull();
  });
});

describe('one-time token of a shown command (PLQ-580)', () => {
  const info = (over: Partial<RunnerInstallCommandResponse['pairingToken']>) => ({ ...install().pairingToken, ...over });
  it('active until it expires, used, or revoked; never a problem once it paired a device', () => {
    const cmd = install();
    expect(tokenProblem(cmd, undefined)).toBeNull();
    expect(tokenProblem(cmd, info({}))).toBeNull();
    expect(tokenProblem(cmd, undefined, Date.parse(cmd.pairingToken.expiresAt) + 1)).toBe('expired');
    expect(tokenProblem(cmd, info({ status: 'expired' }))).toBe('expired');
    expect(tokenProblem(cmd, info({ status: 'revoked' }))).toBe('revoked');
    expect(tokenProblem(cmd, info({ status: 'used', deviceId: null }))).toBe('used');
    expect(tokenProblem(cmd, info({ status: 'used', deviceId: 'd-1' }), Date.parse(cmd.pairingToken.expiresAt) + 1)).toBeNull();
  });
});
