import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { RUN_SKILL_LIMITS, type Id, type MarketplaceService, type RunnerJobSkill } from '@hive/contracts';
import { lstatIn, readFileIn, resolveItemFile } from '../../sdk.ts';

export interface SkillSource {
  slug: string;
  dir: string;
  entry: string;
  description: string;
  version: string | null;
}

export interface UnavailableSkill {
  slug: string;
  reason: string;
}

const NOT_FOUND = 'not installed';
const TURNED_OFF = 'turned off in the Marketplace';
const NO_INSTRUCTIONS = 'it has no readable instruction file';
const UNREADABLE = 'its files could not be read';
const TOO_MANY_FILES = `it has more than ${RUN_SKILL_LIMITS.filesPerSkill} files`;
const FILE_TOO_LARGE = `a file in it is larger than ${RUN_SKILL_LIMITS.fileBytes / 1024} KiB`;
const TOO_LARGE_TOGETHER = `the skills of this run are larger than ${RUN_SKILL_LIMITS.totalBytes / 1024 / 1024} MiB together`;

const YAML_BLOCK_SCALAR_RE = /^[|>][+-]?\d?$/;

export function skillDescription(markdown: string, fallback: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  const own = /^description:[ \t]*(.*)$/m
    .exec(frontmatter?.[1] ?? '')?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '');
  if (own && !YAML_BLOCK_SCALAR_RE.test(own)) return own;
  return fallback || /^#\s+(.+)$/m.exec(markdown.slice(frontmatter?.[0].length ?? 0))?.[1]?.trim() || '';
}

const skillManifestSchema = z.object({
  description: z.string().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  skill: z
    .object({ entry: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

type SkillLog = { warn(obj: object, msg: string): void };

async function readManifest(path: string, log: SkillLog | undefined): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch (err) {
    log?.warn({ err, path }, 'skill manifest is not valid JSON; using defaults');
    return null;
  }
}

function manifestInfo(manifest: unknown, log?: SkillLog): { entry: string; description: string; version: string | null } {
  const parsed = manifest === null || manifest === undefined ? null : skillManifestSchema.safeParse(manifest);
  if (parsed && !parsed.success) log?.warn({ issues: parsed.error.issues }, 'skill manifest is not an object; using defaults');
  const m = parsed?.success ? parsed.data : undefined;
  return {
    entry: m?.skill?.entry ?? 'SKILL.md',
    description: m?.description ?? '',
    version: m?.version ?? null,
  };
}

async function catalogSkillDir(catalogDir: string, slug: string): Promise<string | null> {
  const base = join(catalogDir, 'skills', slug);
  if (!existsSync(base)) return null;
  const versions = (await readdir(base, { withFileTypes: true })).filter((d) => d.isDirectory() && semver.valid(d.name)).map((d) => d.name);
  const best = versions.sort(semver.rcompare)[0];
  return best ? join(base, best) : null;
}

type SkillOptions = { orgId: Id; marketplace?: MarketplaceService | undefined; catalogDir: string; log?: SkillLog | undefined };

async function locateSkill(slug: string, opts: SkillOptions): Promise<{ dir: string; manifest: unknown } | { reason: string }> {
  const item = await opts.marketplace?.getInstalledItem({ orgId: opts.orgId, kind: 'skill', slug });
  if (item && !item.installation.enabled) return { reason: TURNED_OFF };
  if (item && existsSync(item.dir)) return { dir: item.dir, manifest: item.manifest };
  const dir = await catalogSkillDir(opts.catalogDir, slug);
  return dir ? { dir, manifest: await readManifest(join(dir, 'manifest.json'), opts.log) } : { reason: NOT_FOUND };
}

export async function resolveSkills(slugs: string[], opts: SkillOptions): Promise<{ found: SkillSource[]; unavailable: UnavailableSkill[] }> {
  const found: SkillSource[] = [];
  const unavailable: UnavailableSkill[] = [];
  for (const slug of new Set(slugs)) {
    const located = await locateSkill(slug, opts).catch((err: unknown) => {
      opts.log?.warn({ err, slug }, 'reading an installed skill failed');
      return { reason: UNREADABLE };
    });
    if ('reason' in located) {
      unavailable.push({ slug, reason: located.reason });
      continue;
    }
    const info = manifestInfo(located.manifest, opts.log);
    const file = await resolveItemFile(located.dir, info.entry);
    if (!file.ok) {
      if (file.reason !== 'missing') opts.log?.warn({ slug, entry: info.entry, reason: file.reason }, 'skill entry is not a file inside the skill directory; skipping it');
      unavailable.push({ slug, reason: NO_INSTRUCTIONS });
      continue;
    }
    found.push({ slug, dir: located.dir, ...info });
  }
  return { found, unavailable };
}

async function skillFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (folder: string[]): Promise<void> => {
    for (const entry of await readdir(join(dir, ...folder), { withFileTypes: true })) {
      const path = [...folder, entry.name];
      if (entry.name.startsWith('.') || path.join('/') === 'manifest.json') continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path.join('/'));
      if (files.length > RUN_SKILL_LIMITS.filesPerSkill) return;
    }
  };
  await walk([]);
  return files.sort();
}

async function packSkill(source: SkillSource, bytesLeft: number): Promise<{ skill: RunnerJobSkill; bytes: number } | { reason: string }> {
  const entry = source.entry
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .join('/');
  const paths = await skillFiles(source.dir);
  if (paths.length > RUN_SKILL_LIMITS.filesPerSkill) return { reason: TOO_MANY_FILES };
  if (!paths.includes(entry)) return { reason: NO_INSTRUCTIONS };
  const files: RunnerJobSkill['files'] = [];
  let bytes = 0;
  let description = source.description;
  for (const path of paths) {
    const parts = path.split('/');
    const info = await lstatIn(source.dir, parts);
    if (info && info.size > RUN_SKILL_LIMITS.fileBytes) return { reason: FILE_TOO_LARGE };
    const data = await readFileIn(source.dir, parts, RUN_SKILL_LIMITS.fileBytes);
    if (!data) return { reason: UNREADABLE };
    bytes += data.length;
    if (bytes > bytesLeft) return { reason: TOO_LARGE_TOGETHER };
    if (path === entry) description = skillDescription(data.toString('utf8'), source.description);
    files.push({ path, dataBase64: data.toString('base64') });
  }
  return { skill: { slug: source.slug, description, entry, files }, bytes };
}

export async function packSkills(slugs: string[], opts: SkillOptions): Promise<{ skills: RunnerJobSkill[]; unavailable: UnavailableSkill[] }> {
  const { found, unavailable } = await resolveSkills(slugs, opts);
  const skills: RunnerJobSkill[] = [];
  let bytesLeft: number = RUN_SKILL_LIMITS.totalBytes;
  for (const source of found) {
    const packed = await packSkill(source, bytesLeft).catch((err: unknown) => {
      opts.log?.warn({ err, slug: source.slug }, 'reading the files of a skill failed');
      return { reason: UNREADABLE };
    });
    if ('reason' in packed) {
      unavailable.push({ slug: source.slug, reason: packed.reason });
      continue;
    }
    bytesLeft -= packed.bytes;
    skills.push(packed.skill);
  }
  return { skills, unavailable };
}

export const unavailableSkillsNote = (unavailable: UnavailableSkill[]): string => `Skills not available in this run: ${unavailable.map((s) => `${s.slug} (${s.reason})`).join(', ')}.`;

export const skillsDeviceTooOldNote = (slugs: string[]): string =>
  `The device has an older Hive5 version that cannot receive skills, so this run works without: ${slugs.join(', ')}. Update the Hive5 app on the device to use them.`;
