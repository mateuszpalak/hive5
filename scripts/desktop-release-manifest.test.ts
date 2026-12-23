import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildManifest, updaterArtifacts } from './desktop-release-manifest.ts';

const PLATFORMS_PUBLISHED_WITH_0_1_2 = [
  'darwin-aarch64',
  'darwin-aarch64-app',
  'darwin-x86_64',
  'darwin-x86_64-app',
  'linux-x86_64',
  'linux-x86_64-appimage',
  'linux-x86_64-deb',
  'linux-x86_64-rpm',
  'windows-x86_64',
  'windows-x86_64-msi',
  'windows-x86_64-nsis',
];

const input = { tag: 'v0.1.2', repository: 'mateuszpalak/hive5', notes: 'notes', publishedAt: new Date('2026-12-22T15:47:12.080Z') };
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hive5-manifest-'));
  for (const { file } of updaterArtifacts('0.1.2')) {
    writeFileSync(join(dir, file), 'x');
    writeFileSync(join(dir, `${file}.sig`), `sig of ${file}\n`);
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('desktop update manifest', () => {
  it('lists the same platforms as the 0.1.2 release, each with its own signature', () => {
    const manifest = buildManifest({ dir, ...input });
    expect(Object.keys(manifest.platforms).sort()).toEqual(PLATFORMS_PUBLISHED_WITH_0_1_2);
    expect(manifest).toMatchObject({ version: '0.1.2', notes: 'notes', pub_date: '2026-12-22T15:47:12.080Z' });
    expect(manifest.platforms['windows-x86_64']).toEqual({
      signature: 'sig of Hive5_0.1.2_x64_en-US.msi',
      url: 'https://github.com/mateuszpalak/hive5/releases/download/v0.1.2/Hive5_0.1.2_x64_en-US.msi',
    });
  });

  it('refuses a release with a missing or empty signature', () => {
    writeFileSync(join(dir, 'Hive5_0.1.2_amd64.deb.sig'), '\n');
    expect(() => buildManifest({ dir, ...input })).toThrow('empty signature');
    rmSync(join(dir, 'Hive5_0.1.2_amd64.deb.sig'));
    expect(() => buildManifest({ dir, ...input })).toThrow('Hive5_0.1.2_amd64.deb.sig');
  });
});

describe('release workflow', () => {
  const workflow = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/release.yml'), 'utf8');
  const jobs = new Map(
    workflow
      .slice(workflow.indexOf('\njobs:\n') + '\njobs:\n'.length)
      .split(/^(?= {2}[a-z][\w-]*:$)/m)
      .map((job) => [job.slice(2, job.indexOf(':')), job] as const),
  );

  it('uses signing secrets only in jobs of the release environment', () => {
    const withSecrets = [...jobs].filter(([, job]) => /secrets\.(?!GITHUB_TOKEN)/.test(job));
    expect(withSecrets.map(([name]) => name)).toEqual(['desktop-sign']);
    for (const [, job] of withSecrets) expect(job).toContain('\n    environment: release\n');
  });

  it('builds without write access and signs without caches or dependency scripts', () => {
    expect(jobs.get('desktop-build')).toMatch(/permissions:\n {6}contents: read\n/);
    expect(jobs.get('desktop-sign')).not.toMatch(/cache/i);
    expect(jobs.get('desktop-sign')).toContain('npm ci --ignore-scripts');
    expect(jobs.get('desktop-sign')).not.toMatch(/cargo build|tauri build/);
  });
});
