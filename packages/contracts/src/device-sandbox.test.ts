import { describe, expect, it } from 'vitest';
import { agentRunSandbox } from './modules.ts';
import { deviceSandboxSettingsSchema, isSensitiveSandboxPath, runnerClientMessageSchema, runnerJobSandbox, sandboxPathProblem, updateDeviceBodySchema } from './runners.ts';

/** PLQ-554 (D53): device sandbox settings on the wire. */
describe('device sandbox settings', () => {
  it('accepts absolute and home paths, normalized', () => {
    const s = deviceSandboxSettingsSchema.parse({
      enabled: true,
      paths: [
        { path: ' ~/datasets/ ', access: 'read' },
        { path: '/mnt/data', access: 'write' },
      ],
    });
    expect(s.paths).toEqual([
      { path: '~/datasets', access: 'read' },
      { path: '/mnt/data', access: 'write' },
    ]);
    expect(runnerJobSandbox(s)).toEqual({ enabled: true, readPaths: ['~/datasets'], writePaths: ['/mnt/data'] });
  });

  it('refuses paths that would undo the sandbox or are not paths', () => {
    for (const bad of ['', '/', '~', '~/', 'relative', 'C:\\data', '/a/../b', '/a/./b', '/a\u0000b', `/${'x'.repeat(1100)}`]) {
      expect(deviceSandboxSettingsSchema.safeParse({ enabled: true, paths: [{ path: bad, access: 'read' }] }).success, bad).toBe(false);
    }
    expect(sandboxPathProblem('~')).toBe('home');
    expect(sandboxPathProblem('/')).toBe('root');
    // the same path twice with the same access, or too many
    expect(
      deviceSandboxSettingsSchema.safeParse({
        enabled: true,
        paths: [
          { path: '/a', access: 'read' },
          { path: '/a/', access: 'read' },
        ],
      }).success,
    ).toBe(false);
    expect(deviceSandboxSettingsSchema.safeParse({ enabled: true, paths: Array.from({ length: 33 }, (_, i) => ({ path: `/p${i}`, access: 'read' })) }).success).toBe(false);
    expect(updateDeviceBodySchema.safeParse({ sandbox: { enabled: 'yes', paths: [] } }).success).toBe(false);
  });

  it('flags paths that hold keys', () => {
    expect(isSensitiveSandboxPath('~/.ssh')).toBe(true);
    expect(isSensitiveSandboxPath('~/.aws/credentials')).toBe(true);
    // a parent of a key folder exposes it too
    expect(isSensitiveSandboxPath('~/.config')).toBe(true);
    expect(isSensitiveSandboxPath('~/datasets')).toBe(false);
  });

  it('runner messages carry the sandbox (tolerant of unknown values)', () => {
    const hello = runnerClientMessageSchema.parse({ t: 'hello', protocol: 2, sandbox: { kind: 'seatbelt', reason: null } });
    expect(hello).toMatchObject({ sandbox: { kind: 'seatbelt' } });
    const acc = runnerClientMessageSchema.parse({ t: 'run.accepted', runId: '9b2c7d0e-1f43-4a7a-9a55-3f1b8c0d2e11', sandbox: 'container' });
    expect(acc.t === 'run.accepted' && agentRunSandbox(acc.sandbox)).toBeNull();
    expect(agentRunSandbox('seatbelt')).toBe('seatbelt');
  });
});
