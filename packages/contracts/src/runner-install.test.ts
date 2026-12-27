import { describe, expect, it } from 'vitest';
import {
  buildRunnerInstallCommand,
  buildRunnerInstallPromptCommand,
  buildRunnerPairCommand,
  runnerInstallArgsSchema,
  runnerInstallCommandBodySchema,
  runnerInstallEnv,
  runnerInstallFlags,
  runnerInstallStdin,
  runnerInstallStdinFlags,
} from './runner-install.ts';
import { tailscaleAuthKeyBodySchema, tailscaleConnectBodySchema, TAILSCALE_DEFAULT_TAG } from './tailscale.ts';

const token = 'hive_rpt_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const tsKey = 'tskey-auth-kABCDEF1CNTRL-abcdefghijklmnopqrstuvwxyz012345';

describe('runner install args (PLQ-532)', () => {
  it('accepts the minimal args and strips a trailing slash from the server URL', () => {
    expect(runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example.com/', pairingToken: token })).toEqual({ serverUrl: 'https://hive.example.com', pairingToken: token });
  });

  it.each([
    [{ serverUrl: 'ftp://hive.example.com', pairingToken: token }],
    [{ serverUrl: 'https://hive.example.com/$(id)', pairingToken: token }],
    [{ serverUrl: "https://hive.example.com/'x", pairingToken: token }],
    [{ serverUrl: 'https://hive.example.com', pairingToken: 'hive_dev_abcdefghijklmnopqrstuvwxyz' }],
    [{ serverUrl: 'https://hive.example.com', pairingToken: `${token};id` }],
    [{ serverUrl: 'https://hive.example.com', pairingToken: token, tailscaleAuthKey: 'tskey-api-abcdefghijkl' }],
    [{ serverUrl: 'https://hive.example.com', pairingToken: token, name: "vps'1" }],
    [{ serverUrl: 'https://hive.example.com', pairingToken: token, extra: 1 }],
  ])('rejects %j', (args) => {
    expect(runnerInstallArgsSchema.safeParse(args).success).toBe(false);
  });

  it('keeps the secrets out of the flags', () => {
    const args = runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example-a.ts.net', pairingToken: token, tailscaleAuthKey: tsKey, name: 'Build VPS' });
    expect(runnerInstallFlags(args)).toEqual(['--server', 'https://hive.example-a.ts.net', '--name', 'Build VPS']);
    expect(runnerInstallEnv(args)).toEqual({ HIVE5_PAIRING_TOKEN: token, HIVE5_TAILSCALE_AUTH_KEY: tsKey });
    expect(runnerInstallStdinFlags(args)).toEqual(['--server', 'https://hive.example-a.ts.net', '--name', 'Build VPS', '--token-stdin', '--tailscale-auth-key-stdin']);
    expect(runnerInstallStdin(args)).toBe(`${token}\n${tsKey}\n`);
    expect(runnerInstallStdinFlags(args).join(' ')).not.toContain('tskey');
  });

  it('builds the copy-paste command', () => {
    const args = runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example.com', pairingToken: token, tailscaleAuthKey: tsKey, name: 'Build VPS' });
    expect(buildRunnerInstallCommand(args)).toBe(
      `curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf '%s\\n' ${token} ${tsKey} | sudo sh runner.sh --server https://hive.example.com --name 'Build VPS' --token-stdin --tailscale-auth-key-stdin`,
    );
    expect(buildRunnerInstallCommand(runnerInstallArgsSchema.parse({ serverUrl: 'http://10.0.0.5:3560', pairingToken: token }))).toBe(
      `curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf '%s\\n' ${token} | sudo sh runner.sh --server http://10.0.0.5:3560 --token-stdin`,
    );
  });

  it('keeps the secrets out of the arguments of sudo', () => {
    const command = buildRunnerInstallCommand(runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example.com', pairingToken: token, tailscaleAuthKey: tsKey }));
    const sudo = command.slice(command.indexOf('sudo'));
    expect(sudo).not.toContain(token);
    expect(sudo).not.toContain(tsKey);
  });

  it('defaults the install command body and validates the Tailscale part', () => {
    expect(runnerInstallCommandBodySchema.parse({})).toEqual({ ttlMinutes: 15, useAsMyDevice: false });
    expect(runnerInstallCommandBodySchema.parse({ tailscale: {} })).toEqual({ ttlMinutes: 15, useAsMyDevice: false, tailscale: { tags: [TAILSCALE_DEFAULT_TAG], expiryMinutes: 60 } });
    expect(runnerInstallCommandBodySchema.safeParse({ tailscale: { tags: ['hive5-runner'] } }).success).toBe(false);
    expect(runnerInstallCommandBodySchema.safeParse({ tailscale: { expiryMinutes: 61 } }).success).toBe(false);
    expect(runnerInstallCommandBodySchema.safeParse({ ttlMinutes: 61 }).success).toBe(false);
    expect(runnerInstallCommandBodySchema.safeParse({ token }).success).toBe(false);
  });
});

describe('Tailscale contracts (PLQ-532)', () => {
  it('validates the connect body', () => {
    expect(tailscaleConnectBodySchema.parse({ kind: 'oauth', clientId: 'kAbc123CNTRL', clientSecret: 'tskey-client-kAbc123CNTRL-secretsecret' })).toEqual({
      kind: 'oauth',
      clientId: 'kAbc123CNTRL',
      clientSecret: 'tskey-client-kAbc123CNTRL-secretsecret',
      tailnet: '-',
      authKeys: false,
    });
    expect(tailscaleConnectBodySchema.parse({ kind: 'api_key', apiKey: 'tskey-api-kAbc123CNTRL-secretsecret', tailnet: 'example.com', authKeys: true }).tailnet).toBe('example.com');
    expect(tailscaleConnectBodySchema.safeParse({ kind: 'api_key', apiKey: 'tskey-client-kAbc123CNTRL-secret' }).success).toBe(false);
    expect(tailscaleConnectBodySchema.safeParse({ kind: 'oauth', clientId: 'kAbc', clientSecret: 'tskey-api-kAbc123CNTRL-secret' }).success).toBe(false);
    expect(tailscaleConnectBodySchema.safeParse({ kind: 'api_key', apiKey: 'tskey-api-kAbc123CNTRL-secret', tailnet: '../keys' }).success).toBe(false);
    expect(tailscaleConnectBodySchema.safeParse({ kind: 'api_key', apiKey: 'tskey-api-kAbc123CNTRL-secret', baseUrl: 'https://evil.example' }).success).toBe(false);
  });

  it('validates auth key tags', () => {
    expect(tailscaleAuthKeyBodySchema.parse({})).toEqual({ tags: ['tag:hive5-runner'], expiryMinutes: 60 });
    expect(tailscaleAuthKeyBodySchema.parse({ tags: ['tag:ci', 'tag:vps-eu'] }).tags).toEqual(['tag:ci', 'tag:vps-eu']);
    for (const tags of [[], ['ci'], ['tag:'], ['tag:1ci'], ['tag:a b'], ['tag:ci', 'tag:ci'], Array.from({ length: 9 }, (_, i) => `tag:t${i}`)]) {
      expect(tailscaleAuthKeyBodySchema.safeParse({ tags }).success, JSON.stringify(tags)).toBe(false);
    }
    expect(tailscaleAuthKeyBodySchema.safeParse({ expiryMinutes: 4 }).success).toBe(false);
  });
});

describe('runner install command without the secret (PLQ-580)', () => {
  it('downloads runner.sh, reads the token on the terminal and pipes it to --token-stdin', () => {
    const cmd = buildRunnerInstallPromptCommand({ serverUrl: 'https://hive.example.com', name: 'my host' }, ['--install-deps']);
    expect(cmd).toBe(
      "curl -fsSL https://hive5.run/runner.sh -o runner.sh && printf 'Pairing token: ' && read -r HIVE5_TOKEN && printf '%s\\n' \"$HIVE5_TOKEN\" | sudo sh runner.sh --token-stdin --server https://hive.example.com --name 'my host' --install-deps; unset HIVE5_TOKEN",
    );
    expect(cmd).not.toContain('hive_rpt_');
    expect(cmd).not.toContain('HIVE5_PAIRING_TOKEN');
  });
});

describe('device-code pair command (PLQ-586)', () => {
  it('carries no secret and starts runner.sh with the server and name only', () => {
    expect(buildRunnerPairCommand({ serverUrl: 'https://hive.example.com/' })).toBe('curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server https://hive.example.com');
    const cmd = buildRunnerPairCommand({ serverUrl: 'http://10.0.0.5:3560', name: 'Build VPS' }, ['--install-deps']);
    expect(cmd).toBe("curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server http://10.0.0.5:3560 --name 'Build VPS' --install-deps");
    expect(cmd).not.toMatch(/hive_rpt_|HIVE5_PAIRING_TOKEN|--token/);
  });

  it.each([{ serverUrl: 'https://hive.example.com/$(id)' }, { serverUrl: 'ftp://hive.example.com' }, { serverUrl: 'https://hive.example.com', name: "vps'1" }])('refuses %j', (args) => {
    expect(() => buildRunnerPairCommand(args)).toThrow();
  });
});
