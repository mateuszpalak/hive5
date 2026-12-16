import { existsSync, lstatSync } from 'node:fs';
import { cp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { isItemRelativePath, type Id, type MarketplaceService } from '@hive/contracts';
import { lstatIn, readFileIn, realDirIn, removeIn, resolveItemFile, writeFileIn } from '../../sdk.ts';

export const SKILLS_DIR = '.claude/skills';
const MARKER = '.hive-skill';

export interface SkillSource {
  slug: string;
  dir: string | null;
  entry: string;
  description: string;
  version: string | null;
}

export interface MaterializedSkill {
  name: string;
  description: string;
}

export function parseFrontmatter(markdown: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (!m) return { data: {}, body: markdown };
  const data: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) data[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, '').trim();
  }
  return { data, body: markdown.slice(m[0].length) };
}

function yamlString(v: string): string {
  return JSON.stringify(v.replace(/\s+/g, ' ').trim());
}

export function ensureSkillFrontmatter(markdown: string, slug: string, fallbackDescription: string): { text: string; name: string; description: string } {
  const { data, body } = parseFrontmatter(markdown);
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const name = data['name'] || slug;
  const description = data['description'] || fallbackDescription || heading || slug;
  if (data['name'] && data['description']) return { text: markdown, name, description };
  const extra = Object.entries(data)
    .filter(([k]) => k !== 'name' && k !== 'description')
    .map(([k, v]) => `${k}: ${yamlString(v)}`);
  const text = ['---', `name: ${yamlString(name)}`, `description: ${yamlString(description)}`, ...extra, '---', '', body.replace(/^\n+/, '')].join('\n');
  return { text, name, description };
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

export async function resolveSkills(
  slugs: string[],
  opts: { orgId: Id; marketplace?: MarketplaceService | undefined; catalogDir: string; log?: SkillLog | undefined },
): Promise<{ found: SkillSource[]; missing: string[] }> {
  const found: SkillSource[] = [];
  const missing: string[] = [];
  for (const slug of [...new Set(slugs)]) {
    let dir: string | null = null;
    let manifest: unknown = null;
    try {
      const item = await opts.marketplace?.getInstalledItem({ orgId: opts.orgId, kind: 'skill', slug });
      if (item && item.installation.enabled !== false && existsSync(item.dir)) {
        dir = item.dir;
        manifest = item.manifest;
      }
    } catch {}
    if (!dir) {
      dir = await catalogSkillDir(opts.catalogDir, slug);
      if (dir) manifest = await readManifest(join(dir, 'manifest.json'), opts.log);
    }
    const info = manifestInfo(manifest, opts.log);
    const file = dir ? await resolveItemFile(dir, info.entry) : null;
    if (!file?.ok) {
      if (file && file.reason !== 'missing') opts.log?.warn({ slug, entry: info.entry, reason: file.reason }, 'skill entry is not a file inside the skill directory; skipping it');
      missing.push(slug);
      continue;
    }
    found.push({ slug, dir, ...info });
  }
  return { found, missing };
}

const MAX_OWN_SKILL_BYTES = 256 * 1024;

const notLink = (from: string): boolean => !lstatSync(from).isSymbolicLink();

export const SKILLS_BLOCKED_NOTE = 'Skills were not installed: .claude or .claude/skills is a link committed in the repository, which Hive5 leaves as it is';

export async function skillsDirBlocked(isTrackedLink: (rel: string) => Promise<boolean>): Promise<boolean> {
  return (await isTrackedLink('.claude')) || (await isTrackedLink(SKILLS_DIR));
}

export async function materializeSkills(cwd: string, sources: SkillSource[]): Promise<MaterializedSkill[]> {
  const root = await realDirIn(cwd, SKILLS_DIR.split('/'), { replaceLinks: true });
  const wanted = new Set(sources.map((s) => s.slug));
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !wanted.has(entry.name) && (await lstatIn(root, [entry.name, MARKER]))?.isFile()) {
      await removeIn(root, [entry.name]);
    }
  }
  const out: MaterializedSkill[] = [];
  for (const src of sources) {
    if (!isItemRelativePath(src.entry)) continue;
    const existing = await lstatIn(root, [src.slug]);
    if (existing?.isDirectory() && !(await lstatIn(root, [src.slug, MARKER]))?.isFile()) {
      const own = (await readFileIn(root, [src.slug, 'SKILL.md'], MAX_OWN_SKILL_BYTES)) ?? '';
      const { data } = parseFrontmatter(own);
      out.push({ name: data['name'] || src.slug, description: data['description'] || src.description });
      continue;
    }
    await removeIn(root, [src.slug]);
    const target = await realDirIn(root, [src.slug]);
    if (src.dir) {
      await cp(src.dir, target, { recursive: true, filter: (from) => !from.endsWith('/manifest.json') && !/\/\.[^/]+$/.test(from) });
    }
    const entryPath = join(target, src.entry);
    const raw = await readFile(entryPath, 'utf8').catch(() => `# ${src.slug}\n`);
    const fixed = ensureSkillFrontmatter(raw, src.slug, src.description);
    if (src.entry !== 'SKILL.md') await rm(entryPath, { force: true });
    await writeFileIn(target, ['SKILL.md'], fixed.text);
    await writeFileIn(target, [MARKER], JSON.stringify({ slug: src.slug, version: src.version }));
    out.push({ name: fixed.name, description: fixed.description });
  }
  return out;
}

export const SKILLS_PLUGIN_DIR = '.hive/claude-plugin';

export async function prepareSkillsPlugin(cwd: string): Promise<string | null> {
  const hive = await realDirIn(cwd, [SKILLS_PLUGIN_DIR.split('/')[0]!], { replaceLinks: true });
  const pluginName = SKILLS_PLUGIN_DIR.split('/')[1]!;
  await removeIn(hive, [pluginName]);
  if (!(await lstatIn(cwd, SKILLS_DIR.split('/')))?.isDirectory()) return null;
  const src = await realDirIn(cwd, SKILLS_DIR.split('/'));
  const skills: string[] = [];
  for (const e of await readdir(src, { withFileTypes: true })) {
    if (e.isDirectory() && (await lstatIn(src, [e.name, MARKER]))?.isFile() && (await lstatIn(src, [e.name, 'SKILL.md']))?.isFile()) skills.push(e.name);
  }
  if (!skills.length) return null;
  const dir = await realDirIn(hive, [pluginName]);
  await writeFileIn(dir, ['.claude-plugin', 'plugin.json'], JSON.stringify({ name: 'hive', version: '1.0.0', description: 'Skills assigned to the agent in Hive5' }, null, 2));
  const skillsDir = await realDirIn(dir, ['skills']);
  for (const name of skills) await cp(join(src, name), join(skillsDir, name), { recursive: true, filter: (from) => !from.endsWith(`/${MARKER}`) && notLink(from) });
  return dir;
}
