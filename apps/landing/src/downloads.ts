export const DOWNLOAD_PREFIX = '/download/';
export const GITHUB_RELEASES = 'https://github.com/mateuszpalak/hive5/releases/download';

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const MIN_SEGMENTS = 2;
const MAX_SEGMENTS = 4;
const LATEST = 'LATEST';
const LATEST_MAX_AGE_SECONDS = 60;
const REDIRECT_MAX_AGE_SECONDS = 86400;
const ARCH_PACKAGE = /^(hive5-[0-9][0-9A-Za-z._+]*-[0-9]+-x86_64)\.pkg\.tar\.zst(\.sha256)?$/;

export type Fetcher = (input: string, init?: RequestInit & { cf?: Record<string, unknown> }) => Promise<Response>;
export type ReleaseAsset = { tag: string; name: string };

export function downloadKey(pathname: string): string | null {
  if (!pathname.startsWith(DOWNLOAD_PREFIX)) return null;
  const key = pathname.slice(DOWNLOAD_PREFIX.length);
  const parts = key.split('/');
  if (parts.length < MIN_SEGMENTS || parts.length > MAX_SEGMENTS) return null;
  for (const p of parts) if (!SEGMENT.test(p) || p.includes('..')) return null;
  return key;
}

function coreAsset(parts: string[]): ReleaseAsset | null {
  const [, release, name] = parts;
  if (parts.length === 2 && release === LATEST) return { tag: 'core-latest', name: LATEST };
  if (parts.length === 3 && release !== undefined && release !== LATEST && name !== undefined) return { tag: `core-v${release}`, name };
  return null;
}

function archAsset(parts: string[]): ReleaseAsset | null {
  const [, name] = parts;
  if (parts.length !== 2 || name === undefined) return null;
  if (name === LATEST) return { tag: 'arch-latest', name: LATEST };
  const base = ARCH_PACKAGE.exec(name)?.[1];
  return base === undefined ? null : { tag: `arch-${base}`, name };
}

export function releaseAsset(key: string): ReleaseAsset | null {
  const parts = key.split('/');
  if (parts[0] === 'core') return coreAsset(parts);
  if (parts[0] === 'arch') return archAsset(parts);
  return null;
}

export function assetUrl(asset: ReleaseAsset): string {
  return `${GITHUB_RELEASES}/${asset.tag}/${asset.name}`;
}

function plain(status: number, text: string, head: boolean, extra: Record<string, string> = {}): Response {
  return new Response(head ? null : `${text}\n`, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra },
  });
}

async function serveLatest(url: string, head: boolean, fetcher: Fetcher): Promise<Response> {
  const upstream = await fetcher(url, { redirect: 'follow', cf: { cacheTtl: LATEST_MAX_AGE_SECONDS, cacheEverything: true } });
  if (upstream.status === 404) return plain(404, 'Not Found', head);
  if (!upstream.ok) return plain(502, 'Bad Gateway', head);
  const line = (await upstream.text()).split('\n', 1)[0]?.trim() ?? '';
  if (!SEGMENT.test(line)) return plain(502, 'Bad Gateway', head);
  return plain(200, line, head, { 'cache-control': `public, max-age=${LATEST_MAX_AGE_SECONDS}` });
}

export async function serveDownload(request: Request, fetcher: Fetcher): Promise<Response> {
  const head = request.method === 'HEAD';
  if (request.method !== 'GET' && !head) return plain(405, 'Method Not Allowed', false, { allow: 'GET, HEAD' });

  const key = downloadKey(new URL(request.url).pathname);
  const asset = key === null ? null : releaseAsset(key);
  if (asset === null) return plain(404, 'Not Found', head);

  if (asset.name === LATEST) return serveLatest(assetUrl(asset), head, fetcher);
  return new Response(null, {
    status: 302,
    headers: { location: assetUrl(asset), 'cache-control': `public, max-age=${REDIRECT_MAX_AGE_SECONDS}` },
  });
}
