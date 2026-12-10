import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDist = resolve(desktopDir, '../web/dist');

if (!existsSync(webDist)) mkdirSync(webDist, { recursive: true });

const res = spawnSync('cargo', ['test', '--locked', '--lib', 'bindings_are_up_to_date'], {
  cwd: join(desktopDir, 'src-tauri'),
  stdio: 'inherit',
  env: { ...process.env, UPDATE_BINDINGS: '1' },
});
process.exit(res.status ?? 1);
