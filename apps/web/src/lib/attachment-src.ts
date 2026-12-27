import { useEffect, useState } from 'react';
import { platform } from '@/platform';
import { apiUrl } from './api';

interface CachedBlobUrl {
  src: Promise<string>;
  users: number;
}

export const MAX_CACHED_BLOB_URLS = 150;
const cache = new Map<string, CachedBlobUrl>();

export function fetchAttachment(url: string, signal?: AbortSignal): Promise<Response> {
  const token = platform.token();
  return fetch(apiUrl(url), {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    credentials: platform.isNative ? 'omit' : 'include',
    ...(signal ? { signal } : {}),
  });
}

async function fetchBlobUrl(url: string): Promise<string> {
  const res = await fetchAttachment(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}

function evictUnused(): void {
  for (const [url, entry] of cache) {
    if (cache.size <= MAX_CACHED_BLOB_URLS) return;
    if (entry.users > 0) continue;
    cache.delete(url);
    entry.src.then(
      (src) => URL.revokeObjectURL(src),
      () => {},
    );
  }
}

function startEntry(url: string): CachedBlobUrl {
  const entry: CachedBlobUrl = { src: fetchBlobUrl(url), users: 0 };
  entry.src.catch(() => {
    if (cache.get(url) === entry) cache.delete(url);
  });
  return entry;
}

function acquireBlobUrl(url: string): { src: Promise<string>; release: () => void } {
  const entry = cache.get(url) ?? startEntry(url);
  entry.users += 1;
  cache.delete(url);
  cache.set(url, entry);
  evictUnused();
  return {
    src: entry.src,
    release: () => {
      entry.users -= 1;
      evictUnused();
    },
  };
}

export function useAttachmentSrc(url: string | null | undefined): { src: string | null; error: boolean } {
  const direct = !(platform.isNative && platform.token());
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
    const blobUrl = acquireBlobUrl(url);
    blobUrl.src.then(
      (src) => alive && setState({ url, src, error: false }),
      () => alive && setState({ url, src: null, error: true }),
    );
    return () => {
      alive = false;
      blobUrl.release();
    };
  }, [url, direct]);
  return state.url === (url ?? null) ? { src: state.src, error: state.error } : { src: direct && url ? apiUrl(url) : null, error: false };
}
