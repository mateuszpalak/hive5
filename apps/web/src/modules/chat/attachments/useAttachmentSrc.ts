import { useEffect, useState } from 'react';
import { apiUrl, platform } from '@/shell';

/**
 * URL usable as `<img src>` / `<video src>` for a server-relative attachment URL.
 * Browser: the URL itself (the session cookie authorizes it). Desktop (bearer token, other
 * origin): the file is fetched with the token and shown from a blob: URL (cached).
 */
const cache = new Map<string, Promise<string>>();
const MAX_CACHE = 150;

async function fetchBlobUrl(url: string): Promise<string> {
  const token = platform.token();
  const res = await fetch(apiUrl(url), { headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: platform.isNative ? 'omit' : 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

export function blobUrlFor(url: string): Promise<string> {
  let p = cache.get(url);
  if (!p) {
    p = fetchBlobUrl(url);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
    if (cache.size > MAX_CACHE) {
      const oldest = cache.keys().next().value as string;
      void cache
        .get(oldest)
        ?.then((u) => URL.revokeObjectURL(u))
        .catch(() => {});
      cache.delete(oldest);
    }
  }
  return p;
}

export function needsBlobUrls(): boolean {
  return platform.isNative && !!platform.token();
}

export function useAttachmentSrc(url: string | null | undefined): { src: string | null; error: boolean } {
  const direct = !needsBlobUrls();
  const [state, setState] = useState<{ url: string | null; src: string | null; error: boolean }>(() => ({
    url: url ?? null,
    src: url && direct ? apiUrl(url) : null,
    error: false,
  }));
  useEffect(() => {
    if (!url) {
      setState({ url: null, src: null, error: false });
      return;
    }
    if (direct) {
      setState({ url, src: apiUrl(url), error: false });
      return;
    }
    let alive = true;
    setState({ url, src: null, error: false });
    blobUrlFor(url).then(
      (src) => alive && setState({ url, src, error: false }),
      () => alive && setState({ url, src: null, error: true }),
    );
    return () => {
      alive = false;
    };
  }, [url, direct]);
  return state.url === (url ?? null) ? { src: state.src, error: state.error } : { src: direct && url ? apiUrl(url) : null, error: false };
}
