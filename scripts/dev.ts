/**
 * `npm run dev` — runs the API server (node --watch, :3560), the Vite dev server (:5173) and the
 * Hive5 Core daemon (state in data/core, socket data/core/run/hive-core.sock) together with
 * prefixed output. Ctrl+C stops all of them.
 *
 * The daemon is the same runtime production uses (`HIVE_AGENT_RUNTIME=auto` picks it up), so
 * local agent runs exercise the hive-core path instead of silently falling back to the in-process
 * SDK. It needs the binary: `npm run core:build` (or `cargo build --manifest-path
 * crates/hive-core/Cargo.toml`). `HIVE_DEV_CORE=0` skips it; an already running daemon on the
 * socket is reused.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = resolve(REPO, process.env['HIVE_DATA_DIR'] || 'data');
const CORE_STATE = process.env['HIVE_CORE_STATE_DIR'] || join(DATA, 'core');
const CORE_SOCKET = process.env['HIVE_CORE_SOCKET'] || join(CORE_STATE, 'run', 'hive-core.sock');

/** first existing daemon binary (HIVE_CORE_BIN, release, debug; `hive5-core`, then the old `hive-core` name) */
export function coreBinary(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | null {
  const candidates = [
    env['HIVE_CORE_BIN'],
    ...['hive5-core', 'hive-core'].flatMap((bin) => [join(REPO, 'crates/hive-core/target/release', bin), join(REPO, 'crates/hive-core/target/debug', bin)]),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => exists(p)) ?? null;
}

function socketAnswers(path: string): Promise<boolean> {
  return new Promise((r) => {
    const s = connect(path);
    s.once('connect', () => {
      s.end();
      r(true);
    });
    s.once('error', () => r(false));
  });
}

const procs: { name: string; color: string; cmd: string[]; env?: NodeJS.ProcessEnv }[] = [];

async function main() {
  const serverEnv: NodeJS.ProcessEnv = {};
  if (process.env['HIVE_DEV_CORE'] !== '0') {
    if (await socketAnswers(CORE_SOCKET)) {
      console.log(`\x1b[35m[core]\x1b[0m using the running daemon at ${CORE_SOCKET}`);
      serverEnv['HIVE_CORE_SOCKET'] = CORE_SOCKET;
    } else {
      const bin = coreBinary();
      if (bin) {
        mkdirSync(join(DATA, 'workspaces'), { recursive: true });
        procs.push({
          name: 'core',
          color: '\x1b[35m',
          cmd: [bin, 'daemon', '--foreground', '--state-dir', CORE_STATE, '--socket', CORE_SOCKET, '--workspace-root', join(DATA, 'workspaces')],
          env: { HIVE_CORE_LOG: process.env['HIVE_CORE_LOG'] ?? 'info' },
        });
        serverEnv['HIVE_CORE_SOCKET'] = CORE_SOCKET;
      } else {
        console.warn('\x1b[35m[core]\x1b[0m hive5-core binary not found — agents use the in-process SDK. Build it: npm run core:build');
      }
    }
  }
  procs.push(
    { name: 'server', color: '\x1b[33m', cmd: ['npm', 'run', 'dev', '-w', '@hive/server'], env: serverEnv },
    { name: 'web', color: '\x1b[36m', cmd: ['npm', 'run', 'dev', '-w', '@hive/web'] },
  );
  for (const p of procs) start(p);
}

const children: ChildProcess[] = [];
let exiting = false;

function prefix(name: string, color: string, chunk: Buffer) {
  for (const line of chunk.toString().split(/\r?\n/)) if (line) process.stdout.write(`${color}[${name}]\x1b[0m ${line}\n`);
}

function start(p: (typeof procs)[number]) {
  // own process group, so shutdown also stops grandchildren (npm → node/vite)
  const child = spawn(p.cmd[0]!, p.cmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, FORCE_COLOR: '1', ...p.env } });
  child.stdout?.on('data', (c: Buffer) => prefix(p.name, p.color, c));
  child.stderr?.on('data', (c: Buffer) => prefix(p.name, p.color, c));
  child.on('exit', (code) => {
    if (!exiting) {
      console.error(`[${p.name}] exited with ${code}; stopping`);
      shutdown(code ?? 1);
    }
  });
  children.push(child);
}

function shutdown(code = 0) {
  exiting = true;
  for (const c of children) {
    try {
      if (c.pid) process.kill(-c.pid, 'SIGTERM');
    } catch {
      c.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(code), 500);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  void main();
}
