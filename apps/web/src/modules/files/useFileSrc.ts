import { useEffect, useState } from 'react';
import { apiUrl, platform } from '@/shell';

const cache = new Map<string, Promise<string>>();

/** `<img src>` for an attachment URL: direct in the browser (cookie), blob: URL in the desktop app (bearer). */
export function useFileSrc(url: string | null | undefined): string | null {
  const direct = !(platform.isNative && platform.token());
  const [src, setSrc] = useState<string | null>(url && direct ? apiUrl(url) : null);
  useEffect(() => {
    if (!url) return setSrc(null);
    if (direct) return setSrc(apiUrl(url));
    let alive = true;
    let p = cache.get(url);
    if (!p) {
      const token = platform.token();
      p = fetch(apiUrl(url), { headers: token ? { authorization: `Bearer ${token}` } : {} }).then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return URL.createObjectURL(await r.blob());
      });
      p.catch(() => cache.delete(url));
      cache.set(url, p);
    }
    p.then((s) => alive && setSrc(s)).catch(() => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [url, direct]);
  return src;
}
