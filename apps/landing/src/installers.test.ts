import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildRunnerInstallCommand, runnerInstallArgsSchema, runnerInstallEnv, runnerInstallFlags, runnerInstallStdin, runnerInstallStdinFlags, shellQuote } from '@hive/contracts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const serverSh = join(repo, 'apps/landing/public/server.sh');

const run = (...args: string[]) => spawnSync('sh', [serverSh, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HIVE5_BASE_URL: 'http://127.0.0.1:9' } });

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

  it('follows redirects only to https unless a local http mirror was asked for', () => {
    const lines = ['runner.sh', 'install.sh', 'server.sh'].flatMap((name) => read(`apps/landing/public/${name}`).split('\n'));
    const downloads = lines.filter((l) => /(fetch\(\) \{|^\s*if|as_user sh -c ') ?curl -fsSL/.test(l));
    expect(downloads.length).toBe(6);
    for (const line of downloads) expect(line).toMatch(/--proto \S+ --proto-redir \S+/);
    expect(script).toContain("proto='=https'");
  });

  it('writes the .env keys compose.yml and the server read', () => {
    const compose = read('deploy/compose.yml');
    for (const key of ['POSTGRES_PASSWORD', 'SESSION_SECRET', 'HIVE_SETUP_TOKEN', 'HIVE_PORT', 'HIVE_BIND', 'HIVE_PUBLIC_URL', 'HIVE_IMAGE_TAG']) {
      expect(script, key).toMatch(new RegExp(`^${key}=`, 'm'));
    }
    for (const key of ['POSTGRES_PASSWORD', 'HIVE_SETUP_TOKEN', 'HIVE_PORT', 'HIVE_BIND', 'HIVE_PUBLIC_URL', 'HIVE_IMAGE_TAG']) {
      expect(compose, key).toContain(`\${${key}`);
    }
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
    for (const flag of ['--dir', '--url', '--port', '--bind', '--tag', '--no-pull', '--timeout', '--install-docker', '--compose-file', '--print-setup-token', '--no-host-runner', '--host-runner'])
      expect(r.stdout).toContain(flag);
  });

  it('keeps the host secret out of argv, .env and the output', () => {
    const lines = script.split('\n').filter((l) => l.includes('hr_secret') && !l.trimStart().startsWith('#'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line, line).toMatch(
        /^\s*(hr_secret="hive_host_\$\(random_hex 32\)"|\[ \$\{#hr_secret\} -eq 74 \]|hr_hash=\$\(printf '%s' "\$hr_secret" \| sha256sum|printf '%s\\n' "\$hr_secret" \| sh "\$hr_script" --server "\$hr_server" --host-secret-stdin|unset hr_secret)/,
      );
    }
    expect(script).toContain('env_set HIVE_HOST_RUNNER_SECRET_HASH "$hr_hash"');
    expect(script).not.toMatch(/env_set HIVE_HOST_RUNNER_SECRET_HASH "\$hr_secret"/);
    expect(script).toContain('if [ "$host_runner" = auto ] && [ "$fresh_env" = 0 ]; then return 0; fi');
    expect(script).toContain('--no-host-runner) host_runner=0; shift ;;');
  });

  it('prints the setup links with the token only in the fragment', () => {
    expect(script).toContain(`printf '  setup link:   %s/#setup=%s\\n' "$1" "$setup_token"`);
    expect(script).toContain(`printf '  desktop app:  hive5://setup?server=%s#token=%s\\n' "$(url_encode "$1")" "$setup_token"`);
    expect(script).toMatch(/printf ' {2}setup token: {2}%s/);
    for (const line of script.split('\n').filter((l) => l.includes('setup_token') && !l.includes('print_setup_token') && !l.trimStart().startsWith('#'))) {
      expect(line, line).toMatch(/setup_token=|printf '|unset setup_token|\[ \$\{#setup_token\}|HIVE_SETUP_TOKEN=\$setup_token/);
    }
  });

  it('takes a local compose file with --compose-file instead of downloading one', () => {
    const body = script.slice(script.indexOf('get_compose() {'), script.indexOf('# --- install directory and compose.yml'));
    expect(body).toContain('cp "$compose_src" "$1"');
    expect(body).toContain('fetch "$base_url/compose.yml" "$1"');
    expect(script).toContain('get_compose "$tmp"');
    expect(script).toContain(`grep -q 'ghcr.io/mateuszpalak/hive5-server' "$tmp"`);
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
    [['--compose-file'], 'needs a file'],
  ])('rejects %j with exit code 2', (args, message) => {
    const r = run(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
  });
});

describe('server.sh --print-setup-token', () => {
  const bin = mkdtempSync(join(tmpdir(), 'hive5-fake-docker-'));
  afterAll(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$*" >>"$FAKE_CALLS"
case $1 in
  info) exit \${FAKE_INFO:-0} ;;
  ps)
    for a; do
      case $a in
        label=com.docker.compose.project.working_dir=*) [ "\${a#label=com.docker.compose.project.working_dir=}" = "$FAKE_WORKDIR" ] || exit 0 ;;
      esac
    done
    [ -n "$FAKE_IDS" ] && printf '%s\\n' "$FAKE_IDS"
    exit 0 ;;
  inspect)
    case $3 in
      *Labels*) printf '%s\\n' "$FAKE_WORKDIR" ;;
      *Config.Env*) printf 'PORT=3560\\n%s\\n' "$FAKE_ENV" ;;
    esac ;;
  exec)
    case $3 in
      node) printf '%s\\n' "\${FAKE_NEEDS:-yes}" ;;
      sh) [ -n "$FAKE_SECRET" ] && printf '%s\\n' "$FAKE_SECRET" ;;
    esac
    exit 0 ;;
  logs) printf '%s\\n' "$FAKE_LOGS" ;;
esac
exit 0
`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  const calls = join(bin, 'calls.log');
  const TOKEN = `hive_setup_${'a1'.repeat(32)}`;
  const LOGGED = 'hive_setup_Zm9vYmFyLWJhei1xdXV4LTEyMzQ1Njc4OTAtX2Fi';
  const token = (args: string[], fake: Record<string, string>) => {
    writeFileSync(calls, '');
    return spawnSync('sh', [serverSh, '--print-setup-token', ...args], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, FAKE_CALLS: calls, FAKE_IDS: 'c1', FAKE_WORKDIR: '/opt/hive5', FAKE_ENV: '', FAKE_SECRET: '', FAKE_LOGS: '', ...fake },
    });
  };

  it('prints the token from the container environment, and only the token', () => {
    const r = token([], { FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}`, FAKE_LOGS: `setup token ${LOGGED}` });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${TOKEN}\n`);
  });

  it('falls back to the secrets file, then to the last token the server logged', () => {
    expect(token([], { FAKE_SECRET: TOKEN }).stdout).toBe(`${TOKEN}\n`);
    const old = 'hive_setup_b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
    const r = token([], { FAKE_LOGS: `{"msg":"... first admin: ${old}"}\n{"msg":"... first admin: ${LOGGED}"}` });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${LOGGED}\n`);
  });

  it('finds a repository / compose install anywhere, and --dir picks the project directory', () => {
    expect(token([], { FAKE_WORKDIR: '/home/alice/hive5', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` }).stdout).toBe(`${TOKEN}\n`);
    const r = token(['--dir', '/home/alice/hive5/'], { FAKE_WORKDIR: '/home/alice/hive5', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` });
    expect(r.stdout).toBe(`${TOKEN}\n`);
    expect(readFileSync(calls, 'utf8')).toContain('label=com.docker.compose.project.working_dir=/home/alice/hive5');
    const other = token(['--dir', '/srv/other'], { FAKE_WORKDIR: '/home/alice/hive5', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` });
    expect(other.status).toBe(3);
    expect(other.stdout).toBe('');
  });

  it.each([
    ['the first admin exists', { FAKE_NEEDS: 'no', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` }, 4, 'already has its first admin'],
    ['the server does not answer', { FAKE_NEEDS: 'unknown', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` }, 7, 'not answering'],
    ['no server runs', { FAKE_IDS: '' }, 3, 'no running Hive5 server'],
    ['several servers run', { FAKE_IDS: 'c1\nc2', FAKE_ENV: `HIVE_SETUP_TOKEN=${TOKEN}` }, 6, 'pass --dir'],
    ['no token anywhere', { FAKE_LOGS: 'nothing here' }, 5, 'no setup token found'],
    ['a malformed token', { FAKE_ENV: 'HIVE_SETUP_TOKEN=hive_setup_short' }, 5, 'unexpected length'],
    ['Docker is unreachable', { FAKE_INFO: '1' }, 1, 'cannot reach the Docker daemon'],
  ])('prints nothing on stdout when %s', (_name, fake, status, message) => {
    const r = token([], fake);
    expect(r.status).toBe(status);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(message);
    expect(r.stderr).not.toContain(TOKEN);
  });

  it('rejects other options and unsafe directories with exit code 2', () => {
    for (const args of [['--url', 'https://x'], ['--dir', 'relative'], ['--dir', '/opt/$(id)'], ['--dir']]) {
      const r = token(args, {});
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stdout).toBe('');
    }
  });
});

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
    for (const flag of ['--token-stdin', '--tailscale-auth-key-stdin', '--tailscale-auth-key-file', 'HIVE5_TAILSCALE_AUTH_KEY', '--allow-unsandboxed', '5 joining the tailnet failed'])
      expect(r.stdout).toContain(flag);
    expect(r.stdout).not.toContain('set -eu');
  });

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

  it('refuses a new runner without a working sandbox before it pairs, unless the operator allows it', () => {
    const refusal = script.indexOf('no working sandbox for agents, so the runner was not installed');
    const probe = script.indexOf('as_user bwrap --die-with-parent --unshare-all');
    const pairing = script.indexOf('pair_by_code "$@"');
    expect(probe).toBeGreaterThan(0);
    expect(refusal).toBeGreaterThan(probe);
    expect(pairing).toBeGreaterThan(refusal);
    expect(script).toContain('"sandbox": "auto", "required": %s');
  });

  it('ignores an auth key in the environment for --uninstall', () => {
    const r = runRunner(['--uninstall', '--purge', '--user', 'Bad User'], '', { HIVE5_TAILSCALE_AUTH_KEY: tsKey });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid --user');
  });

  it('accepts what the shared install args helpers produce', () => {
    const args = runnerInstallArgsSchema.parse({ serverUrl: 'https://hive.example-a.ts.net', pairingToken: token, tailscaleAuthKey: tsKey, name: 'Build VPS' });
    const viaEnv = runRunner([...runnerInstallFlags(args), '--purge'], '', runnerInstallEnv(args));
    expect(viaEnv.status).toBe(2);
    expect(viaEnv.stderr).toContain('--purge only goes with --uninstall');
    const viaStdin = runRunner([...runnerInstallStdinFlags(args), '--purge'], runnerInstallStdin(args));
    expect(viaStdin.status).toBe(2);
    expect(viaStdin.stderr).toContain('--purge only goes with --uninstall');
    expect(buildRunnerInstallCommand(args)).toContain(`| sudo sh runner.sh ${runnerInstallStdinFlags(args).map(shellQuote).join(' ')}`);
  });

  it('quotes install command values for a POSIX shell', () => {
    for (const value of ['plain', 'with space', "it's", '$(id)', 'a;b', '`x`']) {
      expect(spawnSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' }).stdout).toBe(value);
    }
  });

  const hostSecret = `hive_host_${'0123456789abcdef'.repeat(4)}`;
  it('reads the host secret from stdin and never echoes it', () => {
    const r = runRunner(['--server', 'http://127.0.0.1:3000', '--host-secret-stdin', '--purge'], `${hostSecret}\n`);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('--purge only goes with --uninstall');
    expect(r.stdout + r.stderr).not.toContain(hostSecret);
  });

  it.each([
    [['--host-secret-stdin'], '', 'no host secret on stdin'],
    [['--host-secret-stdin'], 'hive_rpt_abcdefghijklmnopqrstuvwxyz\n', 'hive_host_'],
    [['--host-secret-stdin', '--token-stdin'], `${hostSecret}\n`, 'cannot be combined'],
    [['--host-secret-stdin', '--uninstall'], `${hostSecret}\n`, 'only with an installation'],
  ])('rejects host secret usage %j with exit code 2', (args, input, message) => {
    const r = runRunner(['--server', 'http://127.0.0.1:3000', ...args], input);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
    expect(r.stdout + r.stderr).not.toContain(hostSecret);
  });

  it('the update helper installs nothing before the signature, the checksum and the version are right', () => {
    const from = script.indexOf('write_update_helper() {');
    const helper = script.slice(from, script.indexOf('install_update_helper() {', from));
    const steps = ['is_older "$wanted" "$current"', 'openssl dgst -sha256 -verify', '"$actual" != "$expected"', '"$said" != "$wanted"', 'hive5-core.previous.new', 'mv -f "$bin.new" "$bin"'];
    const at = steps.map((s) => helper.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(helper).toContain('runuser -u "$svc_user" -- "$bin.new" --version');
  });

  it('carries no signing key or a public one, and offers updates only with it', () => {
    const key = /^ {2}signing_key='([^']*)'$/m.exec(script)?.[1];
    expect(key).toMatch(/^$|^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----$/);
    expect(script).toContain('[ -n "$signing_key" ] && [ -z "$binary" ] || return 0');
  });

  it('the claim helper sends the host secret only in curl config on stdin', () => {
    const from = script.indexOf('write_claim_helper() {');
    const helper = script.slice(from, script.indexOf('\nHELPER\n', from));
    const uses = helper.split('\n').filter((l) => /\$secret(?![_A-Za-z])/.test(l) && !l.trimStart().startsWith('#'));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain(`printf 'header = "Authorization: Bearer %s"\\n' "$secret" | curl -sS --max-time 20 -K -`);
    expect(helper).toContain(`printf '%s\\n' "$token" | "$bin" pair --server "$server" --token-file -`);
    expect(helper).toMatch(/410\)\n\s+rm -f "\$secret_file" "\$conf"/);
    expect(script).toContain('RestartPreventExitStatus=2 3 4');
  });

  it('never passes the auth key in an argument to tailscale', () => {
    expect(script).toContain('tailscale up --auth-key="file:$tmp/tailscale-auth-key"');
    expect(script).not.toMatch(/tailscale up[^\n]*\$ts_key/);
  });
});
