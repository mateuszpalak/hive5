import { readFile } from 'node:fs/promises';
import semver from 'semver';
import { z } from 'zod';

export const UPDATE_CHANNELS = ['stable', 'preview'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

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

export function pickUpdate(manifest: StaticManifest, target: string, arch: string, currentVersion: string): UpdateResponse | null {
  const latest = clean(manifest.version);
  const current = clean(currentVersion);
  if (!latest || !current || !semver.gt(latest, current)) return null;
  const key = `${target}-${arch}`;
  const entry = manifest.platforms[key] ?? Object.entries(manifest.platforms).find(([k]) => k.startsWith(`${key}-`))?.[1];
  if (!entry) return null;
  return { version: latest, notes: manifest.notes ?? '', ...(manifest.pub_date ? { pub_date: manifest.pub_date } : {}), url: entry.url, signature: entry.signature };
}

export function newerUpdate(a: UpdateResponse | null, b: UpdateResponse | null): UpdateResponse | null {
  if (!a || !b) return a ?? b;
  return semver.gte(a.version, b.version) ? a : b;
}

export interface ManifestSource {
  get(): Promise<StaticManifest | null>;
}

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
      } catch {}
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
