/**
 * `npm run tauri -w @hive/desktop -- <dev|build|…>` wrapper (docs/HIVE-CORE.md §12).
 *
 * For `dev` and `build` it makes sure the Hive Core sidecar exists as
 * `src-tauri/binaries/hive-core-<target-triple>[.exe]` (built from crates/hive-core with cargo when
 * missing or older than the crate sources) and merges `src-tauri/tauri.sidecar.conf.json`
 * (`bundle.externalBin`). Everything else is passed to the Tauri CLI unchanged.
 *
 *   HIVE_DESKTOP_SIDECAR=0   run without the sidecar (the app then uses a daemon already running
 *                            on this machine, or none)
 *
 * Plain `cargo check` / `cargo test` of src-tauri never needs the binary.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(desktopDir, '../..');
const crateDir = join(repoRoot, 'crates/hive-core');
const binariesDir = join(desktopDir, 'src-tauri/binaries');
const sidecarConfig = 'src-tauri/tauri.sidecar.conf.json';

export function hostTriple(): string {
  const out = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  const m = /^host:\s*(\S+)/m.exec(out.stdout ?? '');
  if (!m) throw new Error('rustc -vV did not report a host triple — install Rust (mise use rust@stable)');
  return m[1]!;
}

/** `--target <triple>` from the Tauri args (release builds), else the host. */
export function targetTriple(args: string[]): string {
  const i = args.indexOf('--target');
  const t = i >= 0 ? args[i + 1] : undefined;
  return t && !t.startsWith('-') ? t : hostTriple();
}

export function sidecarName(triple: string): string {
  return `hive-core-${triple}${triple.includes('windows') ? '.exe' : ''}`;
}

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'target' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(full) : statSync(full).mtimeMs);
  }
  return newest;
}

export function buildSidecar(triple: string, release: boolean): string {
  const target = join(binariesDir, sidecarName(triple));
  const fresh = existsSync(target) && existsSync(crateDir) && statSync(target).mtimeMs >= newestMtime(crateDir);
  if (fresh || (existsSync(target) && !existsSync(crateDir))) return target;
  if (!existsSync(join(crateDir, 'Cargo.toml'))) throw new Error(`crates/hive-core is missing and ${target} does not exist`);
  const universal = triple === 'universal-apple-darwin';
  const triples = universal ? ['aarch64-apple-darwin', 'x86_64-apple-darwin'] : [triple];
  const built: string[] = [];
  for (const t of triples) {
    const args = ['build', '--manifest-path', join(crateDir, 'Cargo.toml'), '--target', t, ...(release ? ['--release', '--locked'] : [])];
    console.log(`[tauri] cargo ${args.join(' ')}`);
    const r = spawnSync('cargo', args, { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`building hive-core for ${t} failed`);
    built.push(join(crateDir, 'target', t, release ? 'release' : 'debug', `hive-core${t.includes('windows') ? '.exe' : ''}`));
  }
  mkdirSync(binariesDir, { recursive: true });
  if (universal) {
    const r = spawnSync('lipo', ['-create', '-output', target, ...built], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('lipo failed');
  } else copyFileSync(built[0]!, target);
  return target;
}

function main(): number {
  const args = process.argv.slice(2);
  const command = args[0];
  const finalArgs = [...args];
  // hive-core has no Windows transport (named pipe) yet: Windows builds are client-only
  let windowsTarget = process.platform === 'win32';
  try {
    windowsTarget = targetTriple(args).includes('windows');
  } catch {
    /* no rustc: decided by the host platform */
  }
  if (windowsTarget && (command === 'dev' || command === 'build')) console.warn('[tauri] Windows: Hive Core sidecar is not available yet — building without it');
  const wantsSidecar = (command === 'dev' || command === 'build') && process.env['HIVE_DESKTOP_SIDECAR'] !== '0' && !windowsTarget;
  if (wantsSidecar && !args.includes(sidecarConfig)) {
    try {
      const triple = targetTriple(args);
      const bin = buildSidecar(triple, command === 'build');
      console.log(`[tauri] sidecar: ${bin}`);
      finalArgs.push('--config', sidecarConfig);
    } catch (err) {
      if (command === 'build') {
        console.error(`[tauri] ${(err as Error).message}`);
        return 1;
      }
      console.warn(`[tauri] running without the Hive Core sidecar: ${(err as Error).message}`);
    }
  }
  const bin = join(repoRoot, 'node_modules/.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');
  const r = spawnSync(existsSync(bin) ? bin : 'tauri', finalArgs, { stdio: 'inherit', cwd: desktopDir, shell: process.platform === 'win32' });
  return r.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
