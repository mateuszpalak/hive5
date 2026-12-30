import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const script = join(root, 'packaging/core/host-data.sh');
const seatbelt = readFileSync(join(root, 'crates/hive5-core/src/seatbelt.rs'), 'utf8');

const HOME_DIR = '/data/people/builder';
const CHECKOUT = '/srv/work (1)/hive';
const CONSTANTS_ON_MAIN = '--seccomp/Users/private/tmp/private/var/foldersSeatbelt is macOS only';

let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'hive5-host-data-'));
  mkdirSync(join(work, 'bin'));
  for (const [name, answer] of [
    ['id', 'builder'],
    ['hostname', 'buildbox'],
  ] as const) {
    const stub = join(work, 'bin', name);
    writeFileSync(stub, `#!/bin/sh\necho ${answer}\n`);
    chmodSync(stub, 0o755);
  }
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

function hostData(text: string, home = HOME_DIR): string {
  const file = join(work, 'binary');
  writeFileSync(file, Buffer.concat([Buffer.from([0x7f, 0, 1]), Buffer.from(text), Buffer.from([0, 0xff])]));
  return execFileSync('bash', ['-euo', 'pipefail', '-c', 'source "$1"; host_data "$2" "$3"', 'sh', script, file, CHECKOUT], {
    encoding: 'utf8',
    env: { PATH: `${join(work, 'bin')}:${process.env.PATH ?? ''}`, HOME: home },
  });
}

function sharedTempDirs(): string[] {
  const list = /SHARED_TEMP_DIRS: &\[&str\] = &\[([^\]]+)\]/.exec(seatbelt)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? '');
}

describe('host data check of packaging/core/release.sh (PLQ-935)', () => {
  it('accepts the constants as the linker laid them out on main', () => {
    expect(hostData(CONSTANTS_ON_MAIN)).toBe('');
  });

  it('accepts every macOS folder of seatbelt.rs right after /Users', () => {
    const dirs = ['/Volumes', ...sharedTempDirs()];
    expect(dirs.length).toBeGreaterThan(3);
    for (const dir of dirs) expect(hostData(`x/Users${dir}y`), dir).toBe('');
  });

  it.each([
    ['a Linux home folder', '/home/alice/src/main.rs'],
    ['a macOS home folder', '/Users/alice/src/main.rs'],
    ['the home folder of the build user', `${HOME_DIR}/.cargo/registry`],
    ['the checkout', `${CHECKOUT}/crates/hive5-core/src/main.rs`],
    ['the user name', 'built by builder.'],
    ['the host name', 'built on buildbox.'],
    ['a tailnet name', 'box.tail1234.ts.net'],
  ])('finds %s alone and next to our own constants', (_name, leak) => {
    for (const text of [leak, `${CONSTANTS_ON_MAIN}${leak}`, `/Users${leak}`, `/Users/private/tmp${leak}`, `${leak}${CONSTANTS_ON_MAIN}`]) {
      expect(hostData(text), text).not.toBe('');
    }
  });

  it('finds the home folder of a build user whose name is one of our constants', () => {
    expect(hostData('/Users/private/tmp/x.rs', '/Users/private')).not.toBe('');
  });

  it('ignores an empty or root home folder', () => {
    for (const home of ['', '/']) expect(hostData('/usr/lib/plain', home)).toBe('');
  });
});
