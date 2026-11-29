import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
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

async function scanCatalog(catalogDir: string, kind: 'skill' | 'app'): Promise<PickerOption[]> {
  const base = join(catalogDir, `${kind}s`);
  if (!existsSync(base)) return [];
  const out: PickerOption[] = [];
  for (const slugDir of await readdir(base, { withFileTypes: true })) {
    if (!slugDir.isDirectory()) continue;
    const versions = (await readdir(join(base, slugDir.name), { withFileTypes: true })).filter((d) => d.isDirectory() && semver.valid(d.name)).map((d) => d.name);
    const latest = versions.sort(semver.rcompare)[0];
    if (!latest) continue;
    try {
      const m = JSON.parse(await readFile(join(base, slugDir.name, latest, 'manifest.json'), 'utf8')) as Record<string, unknown>;
      out.push({
        slug: slugDir.name,
        name: typeof m['name'] === 'string' ? m['name'] : slugDir.name,
        description: typeof m['description'] === 'string' ? m['description'] : '',
        icon: typeof m['icon'] === 'string' ? m['icon'] : null,
        installed: false,
        version: latest,
      });
    } catch {
      /* invalid manifest — skip */
    }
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
    options = await scanCatalog(ctx.config.catalogDir, kind);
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
