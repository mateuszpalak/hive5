import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

interface JscpdConfig {
  ignore: string[];
}

const ROOT = path.resolve(import.meta.dirname, '..');
const CONFIG = path.join(ROOT, '.jscpd.json');
const JSCPD = path.join(ROOT, 'node_modules/.bin/jscpd');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function semver(name: string): number[] | null {
  const m = SEMVER.exec(name);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a: number[], b: number[]): number {
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
}

function olderPluginVersions(): string[] {
  const pluginsDir = path.join(ROOT, 'plugins');
  const older: string[] = [];
  for (const plugin of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!plugin.isDirectory()) continue;
    const versions = readdirSync(path.join(pluginsDir, plugin.name), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && semver(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => compare(semver(a)!, semver(b)!));
    for (const version of versions.slice(0, -1)) older.push(`plugins/${plugin.name}/${version}/**`);
  }
  return older;
}

const config = JSON.parse(readFileSync(CONFIG, 'utf8')) as JscpdConfig;
const ignore = [...config.ignore, ...olderPluginVersions()];
const args = ['--config', CONFIG, '--ignore', ignore.join(','), ...process.argv.slice(2)];
const result = spawnSync(JSCPD, args, { cwd: ROOT, stdio: 'inherit' });
if (result.status !== 0) console.error('Duplication is over the threshold in .jscpd.json (D92). List the clones with `npm run check:dup -- --reporters console`.');
process.exit(result.status ?? 1);
