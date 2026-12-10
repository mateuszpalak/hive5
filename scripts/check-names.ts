import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const SALT = 'hive5-names:';

const MAX_PHRASE = 3;

export const FORBIDDEN = new Set([
  '075828d7898c0e3cdbce7174b365859d9c3e329f0751b658dcf3a8b6b9288b6c',
  '1c0e7be6c2113b279c5df6517c3e2270a841c2a89836770e380a12795d2b066b',
  '3c257b4993563308135093b6f9028a88a124448a96fda792ce630e9a4fa3d5cb',
  '3f63467b0d72192bd828b0340271b9ab5a87877fa2baa384f41f9f32fb5a6525',
  '48bde7354df142d2aa61ebebfe39df63b6bc35a8421c8cfa1471c6ed50d33e65',
  '4e1d2480e9d8eb5654f4b5f98b7bd78a52b7fdda9b082c312d81a4fdc78759fc',
  '555881538bd1f128a716760fa2cef6473bd6214583a4b7820686774546e74711',
  '6e3f622200a5b2a75e65eed070bc309f8e1821f20177641e7d4ad17a539978f6',
  '84274d21253d623fcf45016d2f0c3751a1bcd819e4b0fc33364dadb052269512',
  '89506acb8859a86aec957634bc976623f3b32dcab0df72517edf74396cb915b5',
  'a7b6eb900b431183a44f29ab798c986a99bb7fceb606192a36152cba2df4219e',
  'b11e16cf1400b03d38082a772db398cc59e08649d6a6a2e9be1239c73e0a0a8b',
  'b34b82056339fc9ceca2ee7c2984809540485ea1f84b085ca804d337c9691cc7',
  'b9e82a39e8d609aa5d8013b6c3896c408170666c573ddc24139d5fb2100206fc',
  'c06a43f4f0170d8a94f3c688f2265f16bf147a2c73797c76feaf52ca36200aa1',
  'd473a53254f4ad9cfe47e63336c48ec9345fb5a389c5fe45dc1558b6b7fbd00a',
  'd9081a9620f82c637249c42e3915b2cbdbbe8578bbde6fc5946814aea7f29473',
  'e0c119b6aeb23a2e6b9122abe896fa7e252a17fbee3f1b069298eabeea127f7c',
  'eb1646c2f095f6ddde9dbf75c5dede5e19758c49b5931522259d896c9df5ed08',
  'fd9899a3e7e1546cddf53b48804cfd344aaaa9bad32a3eee191fac9eeb158661',
]);

export const ALLOWED = new Set([
  'CODE_OF_CONDUCT.md',
  'LICENSE',
  'NOTICE',
  'apps/landing/public/fonts/OFL-nunito.txt',
  'apps/server/src/modules/chat/migrations/106_chat_conversations.sql',
  'apps/web/src/assets/fonts/Nunito-OFL.txt',
  'apps/web/src/modules/marketplace/logos/LOGOS.md',
  'crates/hive5-core/src/workspace/herdr_live.rs',
]);

const VERSIONED = /^((?:plugins\/[^/]+)|(?:catalog\/[^/]+\/[^/]+))\/(\d+)\.(\d+)\.(\d+)\//;

type Version = [number, number, number];

export interface Hit {
  path: string;
  line: number;
}

export function hashName(phrase: string): string {
  const words =
    phrase
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return hash('sha256', SALT + words.join(' '));
}

export function findNames(text: string, hashes: ReadonlySet<string>): number[] {
  const found: number[] = [];
  const recent: { word: string; line: number }[] = [];
  let line = 1;
  for (const m of text
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}]+|\n/gu)) {
    if (m[0] === '\n') {
      line++;
      continue;
    }
    recent.push({ word: m[0], line });
    if (recent.length > MAX_PHRASE) recent.shift();
    let phrase = '';
    for (let i = recent.length - 1; i >= 0; i--) {
      phrase = i === recent.length - 1 ? recent[i]!.word : `${recent[i]!.word} ${phrase}`;
      if (hashes.has(hash('sha256', SALT + phrase))) {
        found.push(recent[i]!.line);
        recent.length = 0;
        break;
      }
    }
  }
  return found;
}

function versionOf(path: string): { item: string; version: Version } | null {
  const m = VERSIONED.exec(path);
  return m ? { item: m[1]!, version: [Number(m[2]), Number(m[3]), Number(m[4])] } : null;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function publishedOlderVersions(paths: readonly string[]): Set<string> {
  const latest = new Map<string, Version>();
  for (const path of paths) {
    const v = versionOf(path);
    if (!v) continue;
    const known = latest.get(v.item);
    if (!known || compare(v.version, known) > 0) latest.set(v.item, v.version);
  }
  return new Set(
    paths.filter((path) => {
      const v = versionOf(path);
      return v !== null && compare(v.version, latest.get(v.item)!) < 0;
    }),
  );
}

export function scan(paths: readonly string[], read: (path: string) => string | null, hashes: ReadonlySet<string>, allowed: ReadonlySet<string>): Hit[] {
  const older = publishedOlderVersions(paths);
  return paths
    .filter((path) => !allowed.has(path) && !older.has(path))
    .flatMap((path) => {
      const text = read(path);
      return text === null ? [] : findNames(text, hashes).map((line) => ({ path, line }));
    });
}

function readText(path: string): string | null {
  try {
    const buf = readFileSync(path);
    return buf.includes(0) ? null : buf.toString('utf8');
  } catch {
    return null;
  }
}

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

function main(): void {
  const hits = scan(trackedFiles(), readText, FORBIDDEN, ALLOWED);
  if (hits.length > 0) {
    console.error(`${hits.length} mention(s) of a source of inspiration (D93). Describe the idea without naming the project:`);
    for (const hit of hits) console.error(`  ${hit.path}:${hit.line}`);
    process.exit(1);
  }
  console.log('No names of inspiration sources outside the allowlisted attributions (D93).');
}

if (import.meta.main) main();
