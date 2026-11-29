/**
 * `npm run desktop:bindings` — regenerate `apps/web/src/platform/bindings.ts` from the Tauri command
 * signatures (tauri-specta, PLQ-423). It runs the `bindings_are_up_to_date` cargo test with
 * `UPDATE_BINDINGS=1`, which writes the file instead of comparing it. Plain `cargo test` in
 * src-tauri (and CI) fails while the committed file is stale.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDist = resolve(desktopDir, '../web/dist');

// tauri::generate_context! needs frontendDist to exist; the bindings do not need a web build
if (!existsSync(webDist)) mkdirSync(webDist, { recursive: true });

const res = spawnSync('cargo', ['test', '--locked', '--lib', 'bindings_are_up_to_date'], {
  cwd: join(desktopDir, 'src-tauri'),
  stdio: 'inherit',
  env: { ...process.env, UPDATE_BINDINGS: '1' },
});
process.exit(res.status ?? 1);
