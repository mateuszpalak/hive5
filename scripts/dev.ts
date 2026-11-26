/**
 * `npm run dev` — runs the API server (node --watch, :3560) and the Vite dev server (:5173)
 * together with prefixed output. Ctrl+C stops both.
 */
import { spawn, type ChildProcess } from 'node:child_process';

const procs: { name: string; color: string; cmd: string[] }[] = [
  { name: 'server', color: '\x1b[33m', cmd: ['npm', 'run', 'dev', '-w', '@hive/server'] },
  { name: 'web', color: '\x1b[36m', cmd: ['npm', 'run', 'dev', '-w', '@hive/web'] },
];

const children: ChildProcess[] = [];
let exiting = false;

function prefix(name: string, color: string, chunk: Buffer) {
  for (const line of chunk.toString().split(/\r?\n/)) if (line) process.stdout.write(`${color}[${name}]\x1b[0m ${line}\n`);
}

for (const p of procs) {
  // own process group, so shutdown also stops grandchildren (npm → node/vite)
  const child = spawn(p.cmd[0]!, p.cmd.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, FORCE_COLOR: '1' } });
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

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
