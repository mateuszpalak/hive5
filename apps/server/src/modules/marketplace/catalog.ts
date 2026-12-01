import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import semver from 'semver';
import { MANIFEST_FILE } from '@hive/plugin-sdk/node';
import { resolveItemFile } from '../../sdk.ts';
import { channelTemplateProblems, readVerifiedCatalogManifest, type CatalogManifest } from './channel-template.ts';
import { automationFileSchema, extraWorkflowDeps, validateSkillMd, workflowFileSchema } from './formats.ts';
import { entryFile, isCodeKind, itemKey, KIND_DIRS, type CatalogKind } from './kinds.ts';

/** One immutable version of a marketplace item. */
export interface CatalogVersion {
  kind: CatalogKind;
  slug: string;
  version: string;
  manifest: CatalogManifest;
  /** raw manifest.json (for extension fields the shared schema does not know yet) */
  raw: unknown;
  /** directory with the item's files */
  dir: string;
  sha256: string;
  source: 'builtin' | 'org';
  /** app/provider: directory with loadable code (plugins/<slug>/<version>), null = listing only */
  codeDir: string | null;
  /** org items only */
  orgItemId?: string;
}

export interface CatalogLoadError {
  dir: string;
  error: string;
}

export interface DependencyRef {
  /** kind of the referenced item; `app` refs may resolve to a provider */
  kind: CatalogKind;
  slug: string;
  range: string;
  /** "skills" | "apps" | … as written in the manifest */
  field: 'skills' | 'apps' | 'agents' | 'guidelines' | 'workflows' | 'automations';
}

/** Declared dependencies of a version (manifest.dependencies ∪ agent.skills/apps ∪ dependencies.workflows). */
export function dependenciesOf(v: Pick<CatalogVersion, 'manifest' | 'raw'>): DependencyRef[] {
  const m = v.manifest;
  const out = new Map<string, DependencyRef>();
  const add = (field: DependencyRef['field'], kind: CatalogKind, ref: string) => {
    const [slug = '', range = '*'] = ref.split('@');
    const key = `${kind}:${slug}`;
    const prev = out.get(key);
    // an explicit range wins over the implicit "*" from agent.skills/apps
    if (!prev || prev.range === '*') out.set(key, { kind, slug, range, field });
  };
  for (const r of m.dependencies.skills) add('skills', 'skill', r);
  for (const r of m.dependencies.apps) add('apps', 'app', r);
  for (const r of m.dependencies.agents) add('agents', 'agent', r);
  for (const r of m.dependencies.guidelines) add('guidelines', 'guideline', r);
  for (const r of extraWorkflowDeps(v.raw)) add('workflows', 'workflow', r);
  if (m.kind === 'agent') {
    for (const s of m.agent.skills) add('skills', 'skill', s);
    for (const a of m.agent.apps) add('apps', 'app', a);
  }
  if (m.kind === 'channel-template') {
    // agents added to the channel and pinned workflows / automations are installed with the template
    for (const a of m.channelTemplate.agents) add('agents', 'agent', a);
    for (const w of m.channelTemplate.workflows) add('workflows', 'workflow', w);
    for (const a of m.channelTemplate.automations) add('automations', 'automation', a);
  }
  return [...out.values()];
}

/** In-memory index of catalog versions (builtin and/or org). */
export class CatalogIndex {
  readonly #byKey = new Map<string, CatalogVersion[]>();

  constructor(entries: Iterable<CatalogVersion>) {
    for (const e of entries) {
      const key = itemKey(e.kind, e.slug);
      const list = this.#byKey.get(key) ?? [];
      if (!list.some((x) => x.version === e.version)) list.push(e);
      this.#byKey.set(key, list);
    }
    for (const list of this.#byKey.values()) list.sort((a, b) => semver.rcompare(a.version, b.version));
  }

  /** all versions, newest first */
  versions(kind: CatalogKind, slug: string): CatalogVersion[] {
    return this.#byKey.get(itemKey(kind, slug)) ?? [];
  }

  latest(kind: CatalogKind, slug: string): CatalogVersion | null {
    return this.versions(kind, slug)[0] ?? null;
  }

  get(kind: CatalogKind, slug: string, version: string): CatalogVersion | null {
    return this.versions(kind, slug).find((v) => v.version === version) ?? null;
  }

  has(kind: CatalogKind, slug: string): boolean {
    return this.#byKey.has(itemKey(kind, slug));
  }

  /** latest version of every item (optionally of one kind) */
  latestAll(kind?: CatalogKind): CatalogVersion[] {
    const out: CatalogVersion[] = [];
    for (const list of this.#byKey.values()) {
      const first = list[0];
      if (first && (!kind || first.kind === kind)) out.push(first);
    }
    return out;
  }

  all(): CatalogVersion[] {
    return [...this.#byKey.values()].flat();
  }

  /** New index with additional entries (versions already present are kept). */
  with(extra: Iterable<CatalogVersion>): CatalogIndex {
    return new CatalogIndex([...this.all(), ...extra]);
  }
}

async function subdirs(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
}

/** Validate the content files of a version (entry exists, workflow/automation/skill format). Throws with a Polish message. */
export async function validateContent(manifest: CatalogManifest, readFileText: (path: string) => Promise<string | null>): Promise<void> {
  if (manifest.kind === 'channel-template') {
    const entry = manifest.channelTemplate.canvas?.entry;
    const problems = channelTemplateProblems(manifest.channelTemplate, entry ? await readFileText(entry) : null);
    if (problems.length) throw new Error(problems.join('; '));
    return;
  }
  const entry = entryFile(manifest);
  if (!entry || isCodeKind(manifest.kind)) return;
  const text = await readFileText(entry);
  if (text === null) throw new Error(`Missing file ${entry}`);
  switch (manifest.kind) {
    case 'workflow': {
      const parsed = workflowFileSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error(`${entry}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
      break;
    }
    case 'automation': {
      const parsed = automationFileSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error(`${entry}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      break;
    }
    case 'skill': {
      const res = validateSkillMd(text, manifest.slug);
      if (!res.ok) throw new Error(res.error);
      break;
    }
    case 'guideline':
    case 'agent':
      if (!text.trim()) throw new Error(`${entry} is empty`);
      break;
  }
}

async function readVersionDir(dir: string): Promise<{ manifest: CatalogManifest; raw: unknown; sha256: string }> {
  const { manifest, raw, sha256 } = await readVerifiedCatalogManifest(dir);
  await validateContent(manifest, async (p) => {
    const file = await resolveItemFile(dir, p);
    if (file.ok) return readFile(file.path, 'utf8');
    if (file.reason === 'missing') return null;
    // the caller skips this version and logs the message
    throw new Error(`${p} is not a file inside the item directory (${file.reason})`);
  });
  return { manifest, raw, sha256 };
}

/**
 * Load the built-in marketplace:
 * - `catalog/<kind>s/<slug>/<version>/` (agents, skills, workflows, automations, guidelines; apps/
 *   and providers/ hold listings for code plugins)
 * - `plugins/<slug>/<version>/` code plugins (app/provider). When a plugin has code versions they
 *   replace the catalog listing of the same slug; listings without code (e.g. "coming soon")
 *   stay visible but have `codeDir: null`.
 * Invalid versions are reported in `errors` and skipped.
 */
export async function loadCatalog(opts: { catalogDir: string; pluginsDir: string }): Promise<{ index: CatalogIndex; errors: CatalogLoadError[] }> {
  const errors: CatalogLoadError[] = [];
  const listings: CatalogVersion[] = [];

  for (const [kind, dirName] of Object.entries(KIND_DIRS) as [CatalogKind, string][]) {
    const kindDir = join(opts.catalogDir, dirName);
    for (const slug of await subdirs(kindDir)) {
      for (const version of await subdirs(join(kindDir, slug))) {
        const dir = join(kindDir, slug, version);
        if (!semver.valid(version) || !existsSync(join(dir, MANIFEST_FILE))) continue;
        try {
          const { manifest, raw, sha256 } = await readVersionDir(dir);
          if (manifest.slug !== slug || manifest.version !== version) throw new Error(`manifest ${manifest.slug}@${manifest.version} does not match the directory ${slug}/${version}`);
          const allowed: CatalogKind[] = kind === 'app' ? ['app', 'provider'] : [kind];
          if (!allowed.includes(manifest.kind)) throw new Error(`kind "${manifest.kind}" does not match the directory ${dirName}/`);
          listings.push({ kind: manifest.kind, slug, version, manifest, raw, dir, sha256, source: 'builtin', codeDir: null });
        } catch (err) {
          errors.push({ dir, error: (err as Error).message });
        }
      }
    }
  }

  const code: CatalogVersion[] = [];
  for (const slug of await subdirs(opts.pluginsDir)) {
    for (const version of await subdirs(join(opts.pluginsDir, slug))) {
      const dir = join(opts.pluginsDir, slug, version);
      if (!semver.valid(version) || !existsSync(join(dir, MANIFEST_FILE))) continue;
      try {
        const { manifest, raw, sha256 } = await readVersionDir(dir);
        if (manifest.slug !== slug || manifest.version !== version) throw new Error(`manifest ${manifest.slug}@${manifest.version} does not match the directory ${slug}/${version}`);
        if (!isCodeKind(manifest.kind)) throw new Error('a code plugin must have kind app or provider');
        code.push({ kind: manifest.kind, slug, version, manifest, raw, dir, sha256, source: 'builtin', codeDir: dir });
      } catch (err) {
        errors.push({ dir, error: (err as Error).message });
      }
    }
  }

  const codeKeys = new Set(code.map((c) => itemKey(c.kind, c.slug)));
  const merged = [...code, ...listings.filter((l) => !codeKeys.has(itemKey(l.kind, l.slug)))];
  return { index: new CatalogIndex(merged), errors };
}

const TEXT_EXT = /\.(md|markdown|txt|json|ya?ml|toml|ts|js|mjs|py|sh|rb|go|rs|sql|html|css)$/i;
const MAX_TEXT_FILE = 256 * 1024;

/** Text files of a version dir (for the detail view); manifest.json included, binaries skipped. */
export async function readTextFiles(dir: string, root = dir): Promise<{ path: string; size: number; content: string | null }[]> {
  if (!existsSync(dir)) return [];
  const out: { path: string; size: number; content: string | null }[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await readTextFiles(full, root)));
    else if (entry.isFile()) {
      const size = (await stat(full)).size;
      const path = relative(root, full).split(sep).join('/');
      out.push({ path, size, content: TEXT_EXT.test(entry.name) && size <= MAX_TEXT_FILE ? await readFile(full, 'utf8') : null });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
