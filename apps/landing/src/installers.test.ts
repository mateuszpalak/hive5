import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRunnerInstallCommand, runnerInstallArgsSchema, runnerInstallEnv, runnerInstallFlags, runnerInstallStdin, runnerInstallStdinFlags, shellQuote } from '@hive/contracts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const serverSh = join(repo, 'apps/landing/public/server.sh');

// Usage errors and --help exit before the script looks for Docker or the network.
const run = (...args: string[]) => spawnSync('sh', [serverSh, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HIVE5_BASE_URL: 'http://127.0.0.1:9' } });

// PLQ-525: https://hive5.run/server.sh sets up the stack from compose.yml on a VPS.
describe('server.sh served by the landing page', () => {
  const script = read('apps/landing/public/server.sh');

  it('runs nothing until the whole script is downloaded', () => {
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script).toContain('\nset -eu\n');
    expect(script.trimEnd().split('\n').at(-1)).toBe('main "$@"');
  });

  it('downloads compose.yml from the same origin', () => {
    expect(script).toContain('"$base_url/compose.yml"');
    expect(script).toContain('base_url=${HIVE5_BASE_URL:-https://hive5.run}');
  });

  it('writes the .env keys compose.yml and the server read', () => {
    const compose = read('deploy/compose.yml');
    for (const key of ['POSTGRES_PASSWORD', 'SESSION_SECRET', 'HIVE_SETUP_TOKEN', 'HIVE_PORT', 'HIVE_BIND', 'HIVE_PUBLIC_URL', 'HIVE_IMAGE_TAG']) {
      expect(script, key).toMatch(new RegExp(`^${key}=`, 'm'));
    }
    // compose interpolates these (SESSION_SECRET is read by the server from the mounted .env)
    for (const key of ['POSTGRES_PASSWORD', 'HIVE_SETUP_TOKEN', 'HIVE_PORT', 'HIVE_BIND', 'HIVE_PUBLIC_URL', 'HIVE_IMAGE_TAG']) {
      expect(compose, key).toContain(`\${${key}`);
    }
    // the server accepts only hive_setup_ + at least 22 characters (PLQ-523)
    expect(script).toContain('setup_token="hive_setup_$(random_hex 32)"');
  });

  it('never prints the database password or the session secret', () => {
    expect(script).not.toMatch(/env_get (POSTGRES_PASSWORD|SESSION_SECRET)/);
    for (const line of script.split('\n').filter((l) => /\b(say|warn|fail|printf)\b/.test(l))) {
      expect(line).not.toMatch(/\$\{?(pg_password|session_secret)\b/);
    }
  });

  it('prints its options with --help', () => {
    const r = run('--help');
    expect(r.status).toBe(0);
    for (const flag of ['--dir', '--url', '--port', '--bind', '--tag', '--no-pull', '--timeout', '--install-docker']) expect(r.stdout).toContain(flag);
  });

  // PLQ-583 (D64): a setup link with the token in the #fragment, plus the bare token as a fallback
  it('prints the setup links with the token only in the fragment', () => {
    expect(script).toContain(`printf '  setup link:   %s/#setup=%s\\n' "$1" "$setup_token"`);
    expect(script).toContain(`printf '  desktop app:  hive5://setup?server=%s#token=%s\\n' "$(url_encode "$1")" "$setup_token"`);
    expect(script).toMatch(/printf ' {2}setup token: {2}%s/);
    // the token is read from .env by sed (file argument) and handed only to printf, a shell builtin:
    // it never lands in the argv of another program
    for (const line of script.split('\n').filter((l) => l.includes('setup_token') && !l.trimStart().startsWith('#'))) {
      expect(line, line).toMatch(/setup_token=|printf '|unset setup_token|\[ \$\{#setup_token\}|HIVE_SETUP_TOKEN=\$setup_token/);
    }
  });

  it('installs Docker only with --install-docker, from distribution packages', () => {
    expect(script).toContain('if [ "$install_docker" = 1 ]; then install_docker_packages; fi');
    const body = script.slice(script.indexOf('install_docker_packages() {'), script.indexOf('if [ "$install_docker" = 1 ]'));
    for (const manager of ['apt-get install', 'dnf install', 'pacman -S']) expect(body).toContain(manager);
    expect(body).not.toContain('get.docker.com');
  });

  it.each([
    [['--bogus'], 'unknown option'],
    [['--dir', 'relative/path'], 'absolute path'],
    [['--url', 'hive.example.com'], 'http(s)://'],
    [['--url', 'https://hive.example.com/$x'], 'characters'],
    [['--port', '80a'], 'expects a number'],
    [['--port', '70000'], '1-65535'],
    [['--bind', 'all'], 'IP address'],
    [['--tag', 'latest;rm'], 'image tag'],
    [['--timeout', 'soon'], 'seconds'],
  ])('rejects %j with exit code 2', (args, message) => {
    const r = run(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
  });
});

// PLQ-506 / PLQ-532: https://hive5.run/runner.sh. Only option parsing is exercised here: every
// case ends in a usage error (exit 2) before the script checks for Linux and root, so nothing is
// installed even when the tests run as root.
const runnerSh = join(repo, 'apps/landing/public/runner.sh');
const runRunner = (args: string[], input = '', env: Record<string, string> = {}) =>
  spawnSync('sh', [runnerSh, ...args], { encoding: 'utf8', input, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HIVE5_BASE_URL: 'http://127.0.0.1:9', ...env } });

describe('runner.sh option parsing', () => {
  const script = read('apps/landing/public/runner.sh');
  const token = 'hive_rpt_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const tsKey = 'tskey-auth-kABCDEF1CNTRL-abcdefghijklmnopqrstuvwxyz012345';

  it('runs nothing until the whole script is downloaded', () => {
    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script.trimEnd().split('\n').at(-1)).toBe('main "$@"');
  });

  it('prints its whole header with --help, including the Tailscale options', () => {
    const r = runRunner(['--help']);
    expect(r.status).toBe(0);
    for (const flag of ['--token-stdin', '--tailscale-auth-key-stdin', '--tailscale-auth-key-file', 'HIVE5_TAILSCALE_AUTH_KEY', '5 joining the tailnet failed']) expect(r.stdout).toContain(flag);
    expect(r.stdout).not.toContain('set -eu');
  });

  // `--purge` without `--uninstall` is checked after the secrets: reaching it proves they parsed
  it('reads the pairing token and then the auth key from stdin', () => {
    const r = runRunner(['--server', 'https://hive.example.com', '--token-stdin', '--tailscale-auth-key-stdin', '--purge'], `${token}\n${tsKey}\n`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--purge only goes with --uninstall');
    expect(r.stdout + r.stderr).not.toContain(tsKey);
    expect(r.stdout + r.stderr).not.toContain(token);
  });

  it('reads only the auth key from stdin when the token comes from the environment', () => {
    const r = runRunner(['--server', 'https://hive.example.com', '--tailscale-auth-key-stdin', '--purge'], `${tsKey}\n`, { HIVE5_PAIRING_TOKEN: token });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--purge only goes with --uninstall');
  });

  it.each([
    [['--token-stdin', '--tailscale-auth-key-stdin'], `${token}\n`, 'no auth key on stdin'],
    [['--token-stdin', '--tailscale-auth-key-stdin'], `${token}\ntskey-api-abcdefghijkl\n`, 'tskey-auth-'],
    [['--tailscale-auth-key', 'tskey-auth-short'], '', 'tskey-auth-'],
    [['--tailscale-auth-key', `${tsKey};reboot`], '', 'tskey-auth-'],
    [['--tailscale-auth-key', tsKey, '--uninstall'], '', 'only with an installation'],
    [['--tailscale-auth-key'], '', 'needs a value'],
    [['--token-stdin'], '', 'no token on stdin'],
  ])('rejects %j with exit code 2', (args, input, message) => {
    const r = runRunner(args, input);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
  });

  it('ignores an auth key in the environment for --uninstall', () => {
    const r = runRunner(['--uninstall', '--purge', '--user', 'Bad User'], '', { HIVE5_TAILSCALE_AUTH_KEY: tsKey });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid --user');
  });

  // the server's install command and the desktop's SSH invocation come from these helpers
  it('accepts what the shared install args helpers produce', () => {
    const args = runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example-a.ts.net', pairingToken: token, tailscaleAuthKey: tsKey, name: 'Build VPS' });
    const viaEnv = runRunner([...runnerInstallFlags(args), '--purge'], '', runnerInstallEnv(args));
    expect(viaEnv.status).toBe(2);
    expect(viaEnv.stderr).toContain('--purge only goes with --uninstall');
    const viaStdin = runRunner([...runnerInstallStdinFlags(args), '--purge'], runnerInstallStdin(args));
    expect(viaStdin.status).toBe(2);
    expect(viaStdin.stderr).toContain('--purge only goes with --uninstall');
    expect(buildRunnerInstallCommand(args)).toContain('| sudo HIVE5_PAIRING_TOKEN=');
  });

  it('quotes install command values for a POSIX shell', () => {
    for (const value of ['plain', 'with space', "it's", '$(id)', 'a;b', '`x`']) {
      expect(spawnSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' }).stdout).toBe(value);
    }
  });

  it('never passes the auth key in an argument to tailscale', () => {
    expect(script).toContain('tailscale up --auth-key="file:$tmp/tailscale-auth-key"');
    expect(script).not.toMatch(/tailscale up[^\n]*\$ts_key/);
  });
});
