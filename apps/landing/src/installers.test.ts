import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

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
    for (const flag of ['--dir', '--url', '--port', '--bind', '--tag', '--no-pull', '--timeout']) expect(r.stdout).toContain(flag);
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
