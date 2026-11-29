import { readFile } from 'node:fs/promises';
import semver from 'semver';
import { z } from 'zod';

/**
 * Tauri updater support. Desktop apps ask
 *   GET /api/desktop/updates/{{target}}/{{arch}}/{{current_version}}
 * and expect either 204 (no update) or the dynamic manifest
 *   { version, notes, pub_date, url, signature }.
 * The source is a static `latest.json` as produced by tauri-action (GitHub Releases) or a file
 * dropped into <HIVE_DATA_DIR>/desktop/latest.json.
 *
 * PLQ-436 update channels: `?channel=preview` also reads `latest-preview.json` (next to the stable
 * manifest, or its own URL / file) and serves whichever of the two is newer; without a preview
 * manifest the preview channel gets the stable updates.
 */

export const UPDATE_CHANNELS = ['stable', 'preview'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/** `…/latest.json` → `…/latest-preview.json`; '' when the stable URL does not end with latest.json. */
export function previewManifestUrl(stableUrl: string): string {
  const match = /^(.*\/)latest\.json(\?.*)?$/.exec(stableUrl);
  return match ? `${match[1]}latest-preview.json${match[2] ?? ''}` : '';
}

const platformSchema = z.object({ url: z.string().url(), signature: z.string().min(1) });

export const staticManifestSchema = z.object({
  version: z.string().min(1),
  notes: z.string().optional().default(''),
  pub_date: z.string().optional(),
  platforms: z.record(z.string(), platformSchema),
});
export type StaticManifest = z.infer<typeof staticManifestSchema>;

export interface UpdateResponse {
  version: string;
  notes: string;
  pub_date?: string;
  url: string;
  signature: string;
}

const clean = (v: string) => semver.clean(v.replace(/^v/i, '')) ?? semver.coerce(v)?.version ?? null;

/** Pick the update for one platform, or null when the client is up to date / unsupported. */
export function pickUpdate(manifest: StaticManifest, target: string, arch: string, currentVersion: string): UpdateResponse | null {
  const latest = clean(manifest.version);
  const current = clean(currentVersion);
  if (!latest || !current || !semver.gt(latest, current)) return null;
  const key = `${target}-${arch}`;
  // tauri-action also writes installer-specific keys (linux-x86_64-appimage, windows-x86_64-nsis …)
  const entry = manifest.platforms[key] ?? Object.entries(manifest.platforms).find(([k]) => k.startsWith(`${key}-`))?.[1];
  if (!entry) return null;
  return { version: latest, notes: manifest.notes ?? '', ...(manifest.pub_date ? { pub_date: manifest.pub_date } : {}), url: entry.url, signature: entry.signature };
}

/** The newer of two candidate updates (preview channel: preview vs stable). */
export function newerUpdate(a: UpdateResponse | null, b: UpdateResponse | null): UpdateResponse | null {
  if (!a || !b) return a ?? b;
  return semver.gte(a.version, b.version) ? a : b;
}

export interface ManifestSource {
  get(): Promise<StaticManifest | null>;
}

/** Remote latest.json (cached) with a local file override. */
export function createManifestSource(opts: { url: string; file: string; ttlMs?: number; fetchImpl?: typeof fetch; log?: { warn(o: object, m: string): void } }): ManifestSource {
  const ttl = opts.ttlMs ?? 5 * 60_000;
  let cache: { at: number; value: StaticManifest | null } | null = null;
  const parse = (raw: unknown): StaticManifest | null => {
    const res = staticManifestSchema.safeParse(raw);
    if (!res.success) {
      opts.log?.warn({ issues: res.error.issues.slice(0, 5) }, 'invalid desktop update manifest');
      return null;
    }
    return res.data;
  };
  return {
    async get() {
      try {
        return parse(JSON.parse(await readFile(opts.file, 'utf8')));
      } catch {
        /* no local override */
      }
      if (!opts.url) return null;
      if (cache && Date.now() - cache.at < ttl) return cache.value;
      let value: StaticManifest | null = null;
      try {
        const res = await (opts.fetchImpl ?? fetch)(opts.url, { headers: { accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(10_000) });
        if (res.ok) value = parse(await res.json());
        else if (res.status !== 404) opts.log?.warn({ status: res.status }, 'desktop update manifest unavailable');
      } catch (err) {
        opts.log?.warn({ err }, 'desktop update manifest fetch failed');
      }
      cache = { at: Date.now(), value };
      return value;
    },
  };
}
