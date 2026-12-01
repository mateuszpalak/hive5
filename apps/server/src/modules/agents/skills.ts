import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { isItemRelativePath, type Id, type MarketplaceService } from '@hive/contracts';
import { resolveItemFile } from '../../sdk.ts';

/**
 * Agent Skills (`SKILL.md` with YAML frontmatter) are materialised into the run's workspace at
 * `.claude/skills/<slug>/`, where Claude Code discovers them (setting source "project").
 * Directories we write carry a `.hive-skill` marker so we can refresh/remove them without ever
 * touching skills that belong to the repository itself.
 */

export const SKILLS_DIR = '.claude/skills';
const MARKER = '.hive-skill';

export interface SkillSource {
  slug: string;
  /** directory with SKILL.md (+ references); null when only inline content is known */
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

/** Make sure a SKILL.md has the `name` and `description` frontmatter Claude requires. */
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

/** The manifest fields a skill uses; a field of the wrong type falls back to its default. */
const skillManifestSchema = z.object({
  description: z.string().optional().catch(undefined),
  version: z.string().optional().catch(undefined),
  skill: z
    .object({ entry: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

type SkillLog = { warn(obj: object, msg: string): void };

/** Read a catalog `manifest.json`: missing file = null, invalid JSON is logged and treated as missing. */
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

/** Highest semver version dir of `<catalogDir>/skills/<slug>/`. */
async function catalogSkillDir(catalogDir: string, slug: string): Promise<string | null> {
  const base = join(catalogDir, 'skills', slug);
  if (!existsSync(base)) return null;
  const versions = (await readdir(base, { withFileTypes: true })).filter((d) => d.isDirectory() && semver.valid(d.name)).map((d) => d.name);
  const best = versions.sort(semver.rcompare)[0];
  return best ? join(base, best) : null;
}

/** Find skill files: the org's marketplace installation first, then the built-in catalog. */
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
    } catch {
      /* marketplace unavailable: fall back to the catalog */
    }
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

/** Copy skills into `<cwd>/.claude/skills/<slug>/` and remove stale Hive-managed ones. */
export async function materializeSkills(cwd: string, sources: SkillSource[]): Promise<MaterializedSkill[]> {
  const root = join(cwd, SKILLS_DIR);
  await mkdir(root, { recursive: true });
  const wanted = new Set(sources.map((s) => s.slug));
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !wanted.has(entry.name) && existsSync(join(root, entry.name, MARKER))) {
      await rm(join(root, entry.name), { recursive: true, force: true });
    }
  }
  const out: MaterializedSkill[] = [];
  for (const src of sources) {
    // resolveSkills checked the entry; this keeps the copy and the rm below inside the target
    if (!isItemRelativePath(src.entry)) continue;
    const target = join(root, src.slug);
    if (existsSync(target) && !existsSync(join(target, MARKER))) {
      // the repository ships its own skill with this name: keep it
      const own = await readFile(join(target, 'SKILL.md'), 'utf8').catch(() => '');
      const { data } = parseFrontmatter(own);
      out.push({ name: data['name'] || src.slug, description: data['description'] || src.description });
      continue;
    }
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    if (src.dir) {
      await cp(src.dir, target, { recursive: true, filter: (from) => !from.endsWith('/manifest.json') && !/\/\.[^/]+$/.test(from) });
    }
    const entryPath = join(target, src.entry);
    const raw = await readFile(entryPath, 'utf8').catch(() => `# ${src.slug}\n`);
    const fixed = ensureSkillFrontmatter(raw, src.slug, src.description);
    if (src.entry !== 'SKILL.md') await rm(entryPath, { force: true });
    await writeFile(join(target, 'SKILL.md'), fixed.text);
    await writeFile(join(target, MARKER), JSON.stringify({ slug: src.slug, version: src.version }));
    out.push({ name: fixed.name, description: fixed.description });
  }
  return out;
}

/** plugin dir (inside the workspace, git-excluded via `/.hive/`) that carries the Hive5 skills to Claude Code */
export const SKILLS_PLUGIN_DIR = '.hive/claude-plugin';

/**
 * Hive-materialised skills as a local Claude Code plugin (`--plugin-dir`), for sessions that load
 * no settings sources (`--setting-sources ""`): a repository's own `.claude/` (hooks, agents,
 * commands, settings) is then never picked up, only the skills Hive5 marked. Returns the plugin
 * dir, or null when there are no Hive5 skills.
 */
export async function prepareSkillsPlugin(cwd: string): Promise<string | null> {
  const src = join(cwd, SKILLS_DIR);
  const dir = join(cwd, SKILLS_PLUGIN_DIR);
  await rm(dir, { recursive: true, force: true });
  if (!existsSync(src)) return null;
  const skills = (await readdir(src, { withFileTypes: true })).filter((e) => e.isDirectory() && existsSync(join(src, e.name, MARKER)) && existsSync(join(src, e.name, 'SKILL.md')));
  if (!skills.length) return null;
  await mkdir(join(dir, '.claude-plugin'), { recursive: true });
  await writeFile(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hive', version: '1.0.0', description: 'Skills assigned to the agent in Hive5' }, null, 2));
  for (const e of skills) await cp(join(src, e.name), join(dir, 'skills', e.name), { recursive: true, filter: (from) => !from.endsWith(`/${MARKER}`) });
  return dir;
}
