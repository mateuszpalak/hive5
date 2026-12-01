import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import type { AppPlugin, Manifest, PluginHost, PluginModule, ProviderPlugin } from '@hive/plugin-sdk';
import { readVerifiedManifest } from '@hive/plugin-sdk/node';
import { resolveItemFile } from './item-path.ts';
import type { Logger } from './logger.ts';

export interface PluginVersionInfo {
  slug: string;
  version: string;
  dir: string;
  manifest: Manifest;
  sha256: string;
}

export type LoadedPlugin = { kind: 'provider'; info: PluginVersionInfo; instance: ProviderPlugin } | { kind: 'app'; info: PluginVersionInfo; instance: AppPlugin };

/**
 * Code plugins live in `plugins/<slug>/<version>/` (manifest.json + entry, default index.ts).
 * Every version directory is a different module URL, so loading a new version and switching the
 * active pointer hot-swaps a plugin without restarting the server. Previous instances are disposed.
 */
export class PluginRegistry {
  readonly #dir: string;
  readonly #dataDir: string;
  readonly #baseUrl: string;
  readonly #log: Logger;
  #available = new Map<string, PluginVersionInfo[]>();
  readonly #loaded = new Map<string, LoadedPlugin>(); // key slug@version
  readonly #active = new Map<string, string>(); // slug -> version
  readonly #loading = new Map<string, Promise<LoadedPlugin>>();

  constructor(opts: { pluginsDir: string; dataDir: string; baseUrl: string; log: Logger }) {
    this.#dir = opts.pluginsDir;
    this.#dataDir = opts.dataDir;
    this.#baseUrl = opts.baseUrl;
    this.#log = opts.log;
  }

  get pluginsDir(): string {
    return this.#dir;
  }

  /** Rescan plugins/ for slugs and versions. Invalid manifests are logged and skipped. */
  async scan(): Promise<PluginVersionInfo[]> {
    const found = new Map<string, PluginVersionInfo[]>();
    if (existsSync(this.#dir)) {
      for (const slugDir of await readdir(this.#dir, { withFileTypes: true })) {
        if (!slugDir.isDirectory()) continue;
        const versions: PluginVersionInfo[] = [];
        for (const verDir of await readdir(join(this.#dir, slugDir.name), { withFileTypes: true })) {
          if (!verDir.isDirectory() || !semver.valid(verDir.name)) continue;
          const dir = join(this.#dir, slugDir.name, verDir.name);
          if (!existsSync(join(dir, 'manifest.json'))) continue;
          try {
            const { manifest, sha256 } = await readVerifiedManifest(dir);
            if (manifest.slug !== slugDir.name || manifest.version !== verDir.name) {
              throw new Error(`manifest ${manifest.slug}@${manifest.version} does not match its directory`);
            }
            if (manifest.kind !== 'provider' && manifest.kind !== 'app') throw new Error(`a code plugin must have kind provider/app`);
            versions.push({ slug: manifest.slug, version: manifest.version, dir, manifest, sha256 });
          } catch (err) {
            this.#log.warn({ err, dir }, 'skipping invalid plugin version');
          }
        }
        if (versions.length)
          found.set(
            slugDir.name,
            versions.sort((a, b) => semver.rcompare(a.version, b.version)),
          );
      }
    }
    this.#available = found;
    return [...found.values()].flat();
  }

  available(slug?: string): PluginVersionInfo[] {
    if (slug) return this.#available.get(slug) ?? [];
    return [...this.#available.values()].flat();
  }

  /** Active version of a plugin: explicitly activated, else the highest available. */
  activeVersion(slug: string): string | null {
    return this.#active.get(slug) ?? this.#available.get(slug)?.[0]?.version ?? null;
  }

  /** Load (once) a specific version. */
  async load(slug: string, version?: string): Promise<LoadedPlugin> {
    if (!this.#available.has(slug)) await this.scan();
    const ver = version ?? this.activeVersion(slug);
    const info = this.#available.get(slug)?.find((v) => v.version === ver);
    if (!info) throw new Error(`Plugin ${slug}${ver ? `@${ver}` : ''} is not available`);
    const key = `${slug}@${info.version}`;
    const cached = this.#loaded.get(key);
    if (cached) return cached;
    const inflight = this.#loading.get(key);
    if (inflight) return inflight;
    const p = this.#import(info).finally(() => this.#loading.delete(key));
    this.#loading.set(key, p);
    return p;
  }

  async #import(info: PluginVersionInfo): Promise<LoadedPlugin> {
    const entry = info.manifest.kind === 'provider' ? info.manifest.provider.entry : info.manifest.kind === 'app' ? info.manifest.app.entry : 'index.ts';
    const file = await resolveItemFile(info.dir, entry);
    if (!file.ok) {
      this.#log.warn({ slug: info.slug, version: info.version, entry, reason: file.reason }, 'plugin entry is not a file inside the plugin directory; not loading it');
      throw new Error(`Plugin ${info.slug}@${info.version}: entry "${entry}" is not a file inside the plugin directory (${file.reason})`);
    }
    const url = pathToFileURL(file.path);
    url.searchParams.set('sha', info.sha256.slice(0, 12));
    const mod = (await import(url.href)) as { default?: PluginModule };
    const def = mod.default;
    if (!def || (def.kind !== 'provider' && def.kind !== 'app') || typeof def.create !== 'function') {
      throw new Error(`Plugin ${info.slug}@${info.version}: the default export must come from defineProviderPlugin/defineAppPlugin`);
    }
    if (def.kind !== info.manifest.kind) throw new Error(`Plugin ${info.slug}: kind in the manifest (${info.manifest.kind}) ≠ in the code (${def.kind})`);
    const dataDir = join(this.#dataDir, 'plugins', info.slug);
    await mkdir(dataDir, { recursive: true });
    const host: PluginHost = {
      manifest: info.manifest,
      dir: info.dir,
      dataDir,
      hiveDataDir: this.#dataDir,
      log: this.#log.child({ plugin: `${info.slug}@${info.version}` }),
      baseUrl: this.#baseUrl,
    };
    const loaded: LoadedPlugin = def.kind === 'provider' ? { kind: 'provider', info, instance: await def.create(host) } : { kind: 'app', info, instance: await def.create(host) };
    this.#loaded.set(`${info.slug}@${info.version}`, loaded);
    this.#log.info({ plugin: info.slug, version: info.version }, 'plugin loaded');
    return loaded;
  }

  /** Switch the active version (after install/update) and dispose other loaded versions. */
  async activate(slug: string, version: string): Promise<LoadedPlugin> {
    await this.scan();
    const loaded = await this.load(slug, version);
    this.#active.set(slug, version);
    for (const [key, other] of this.#loaded) {
      if (other.info.slug === slug && other.info.version !== version) {
        this.#loaded.delete(key);
        await other.instance.dispose?.().catch((err: unknown) => this.#log.warn({ err, key }, 'plugin dispose failed'));
      }
    }
    return loaded;
  }

  /** Unload all versions of a plugin (after uninstall). */
  async deactivate(slug: string): Promise<void> {
    this.#active.delete(slug);
    for (const [key, p] of this.#loaded) {
      if (p.info.slug !== slug) continue;
      this.#loaded.delete(key);
      await p.instance.dispose?.().catch((err: unknown) => this.#log.warn({ err, key }, 'plugin dispose failed'));
    }
  }

  async getProvider(id: string): Promise<ProviderPlugin> {
    const p = await this.load(id);
    if (p.kind !== 'provider') throw new Error(`Plugin ${id} is not a provider`);
    return p.instance;
  }

  async getApp(slug: string, version?: string): Promise<AppPlugin> {
    const p = await this.load(slug, version);
    if (p.kind !== 'app') throw new Error(`Plugin ${slug} is not an app`);
    return p.instance;
  }

  async close(): Promise<void> {
    for (const p of this.#loaded.values()) await p.instance.dispose?.().catch(() => {});
    this.#loaded.clear();
  }
}
