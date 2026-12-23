import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface UpdaterArtifact {
  file: string;
  platforms: string[];
}

export function updaterArtifacts(version: string): UpdaterArtifact[] {
  return [
    { file: `Hive5_${version}_amd64.AppImage`, platforms: ['linux-x86_64', 'linux-x86_64-appimage'] },
    { file: `Hive5_${version}_amd64.deb`, platforms: ['linux-x86_64-deb'] },
    { file: `Hive5-${version}-1.x86_64.rpm`, platforms: ['linux-x86_64-rpm'] },
    { file: `Hive5_${version}_x64_en-US.msi`, platforms: ['windows-x86_64', 'windows-x86_64-msi'] },
    { file: `Hive5_${version}_x64-setup.exe`, platforms: ['windows-x86_64-nsis'] },
    { file: `Hive5_${version}_x64.app.tar.gz`, platforms: ['darwin-x86_64', 'darwin-x86_64-app'] },
    { file: `Hive5_${version}_aarch64.app.tar.gz`, platforms: ['darwin-aarch64', 'darwin-aarch64-app'] },
  ];
}

export interface ManifestInput {
  dir: string;
  tag: string;
  repository: string;
  notes: string;
  publishedAt: Date;
}

export function buildManifest({ dir, tag, repository, notes, publishedAt }: ManifestInput) {
  const version = tag.replace(/^v/, '');
  const artifacts = updaterArtifacts(version);
  const missing = artifacts.flatMap(({ file }) => [file, `${file}.sig`]).filter((name) => !existsSync(join(dir, name)));
  if (missing.length > 0) throw new Error(`missing in ${dir}: ${missing.join(', ')}`);
  const platforms = artifacts.flatMap(({ file, platforms: keys }) => {
    const signature = readFileSync(join(dir, `${file}.sig`), 'utf8').trim();
    if (!signature) throw new Error(`empty signature: ${file}.sig`);
    const url = `https://github.com/${repository}/releases/download/${tag}/${file}`;
    return keys.map((key) => [key, { signature, url }] as const);
  });
  return { version, notes, pub_date: publishedAt.toISOString(), platforms: Object.fromEntries(platforms) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, tag, repository] = process.argv.slice(2);
  if (!dir || !tag || !repository) {
    console.error('usage: RELEASE_NOTES=... node scripts/desktop-release-manifest.ts <assets dir> <tag> <owner/repository>');
    process.exit(2);
  }
  const manifest = buildManifest({ dir, tag, repository, notes: process.env['RELEASE_NOTES'] ?? '', publishedAt: new Date() });
  writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`latest.json: ${manifest.version}, ${Object.keys(manifest.platforms).length} platforms`);
}
