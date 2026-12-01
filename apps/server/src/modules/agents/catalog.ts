import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import type { Id, MarketplaceKind } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

/** Skills / apps that can be assigned to an agent (for the agent form pickers). */
export interface PickerOption {
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  installed: boolean;
  version: string | null;
}

/** The manifest fields a picker shows; a field of the wrong type falls back to its default. */
const pickerManifestSchema = z.object({
  name: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  icon: z.string().optional().catch(undefined),
});

export async function scanCatalog(catalogDir: string, kind: 'skill' | 'app', log: { warn(obj: object, msg: string): void }): Promise<PickerOption[]> {
  const base = join(catalogDir, `${kind}s`);
  if (!existsSync(base)) return [];
  const out: PickerOption[] = [];
  for (const slugDir of await readdir(base, { withFileTypes: true })) {
    if (!slugDir.isDirectory()) continue;
    const versions = (await readdir(join(base, slugDir.name), { withFileTypes: true })).filter((d) => d.isDirectory() && semver.valid(d.name)).map((d) => d.name);
    const latest = versions.sort(semver.rcompare)[0];
    if (!latest) continue;
    const path = join(base, slugDir.name, latest, 'manifest.json');
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, 'utf8'));
    } catch (err) {
      log.warn({ err, path }, 'cannot read catalog manifest; skipping it');
      continue;
    }
    const parsed = pickerManifestSchema.safeParse(raw);
    if (!parsed.success) {
      log.warn({ path, issues: parsed.error.issues }, 'catalog manifest is not an object; skipping it');
      continue;
    }
    const m = parsed.data;
    out.push({
      slug: slugDir.name,
      name: m.name ?? slugDir.name,
      description: m.description ?? '',
      icon: m.icon ?? null,
      installed: false,
      version: latest,
    });
  }
  return out;
}

export async function pickerOptions(ctx: ModuleContext, orgId: Id, kind: Extract<MarketplaceKind, 'skill' | 'app'>): Promise<PickerOption[]> {
  const marketplace = ctx.services.optional('marketplace');
  let options: PickerOption[] = [];
  if (marketplace) {
    try {
      const items = await marketplace.list({ orgId, kind });
      options = items.map((i) => ({
        slug: i.slug,
        name: i.name,
        description: i.description,
        icon: i.icon,
        installed: Boolean(i.installed && i.installed.enabled !== false),
        version: i.installed?.version ?? i.latestVersion,
      }));
    } catch (err) {
      ctx.log.warn({ err, kind }, 'marketplace list failed; using catalog');
    }
  }
  if (options.length === 0) {
    options = await scanCatalog(ctx.config.catalogDir, kind, ctx.log);
    if (kind === 'app') {
      // app plugins present on the server count as available
      const plugins = new Set(
        ctx.plugins
          .available()
          .filter((p) => p.manifest.kind === 'app')
          .map((p) => p.slug),
      );
      for (const o of options) o.installed = plugins.has(o.slug);
      for (const slug of plugins) {
        if (options.some((o) => o.slug === slug)) continue;
        const info = ctx.plugins.available(slug)[0]!;
        options.push({ slug, name: info.manifest.name, description: info.manifest.description, icon: info.manifest.icon, installed: true, version: info.version });
      }
    } else {
      for (const o of options) o.installed = true; // built-in catalog skills are usable without installation
    }
  }
  return options.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name, 'pl'));
}
