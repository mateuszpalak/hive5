import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Outbound HTTP guard for remote A2A agents. Cards and the interface URLs inside them are chosen
 * by the remote party, so every request (and every redirect hop) must go to a public address:
 * loopback, private, link-local, CGNAT (Tailscale 100.64/10), unique-local and other special
 * ranges are refused unless the host is explicitly allowlisted. Responses are size-limited.
 */

// separate lists: BlockList matches IPv4 against IPv4-mapped IPv6 rules (::ffff:0:0/96)
const blocked = new BlockList();
const blocked6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked6.addSubnet(net, prefix, 'ipv6');

/** Is this IP literal outside the public internet (or not an IP at all)? */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return blocked.check(ip, 'ipv4');
  if (kind === 6) {
    // IPv4-mapped (::ffff:a.b.c.d) → check the embedded IPv4 address
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    return blocked6.check(ip, 'ipv6');
  }
  return true;
}

export class BlockedRequestError extends Error {
  override name = 'BlockedRequestError';
}

export interface NetGuardOptions {
  /** hostnames (lowercase) that may resolve to private addresses (e.g. a tailnet peer) */
  allowedPrivateHosts?: readonly string[];
  /** DNS resolver (tests) */
  lookup?: (host: string) => Promise<string[]>;
  maxRedirects?: number;
  /** max response body size (bytes) */
  maxResponseBytes?: number;
}

const defaultLookup = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Throws BlockedRequestError when the URL may not be fetched. */
export async function assertPublicUrl(raw: string | URL, opts: Pick<NetGuardOptions, 'allowedPrivateHosts' | 'lookup'> = {}): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedRequestError('Only http(s) addresses are allowed');
  if (url.username || url.password) throw new BlockedRequestError('The address cannot contain login data');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if ((opts.allowedPrivateHosts ?? []).includes(host)) return url;
  const addresses = isIP(host) ? [host] : await (opts.lookup ?? defaultLookup)(host).catch(() => [] as string[]);
  if (!addresses.length) throw new BlockedRequestError(`Cannot resolve the address ${host}`);
  if (addresses.some(isPrivateAddress)) throw new BlockedRequestError(`The address ${host} points to a private or local network; the connection is blocked`);
  return url;
}

/** Response whose body errors once more than `max` bytes were read. */
export function limitResponse(res: Response, max: number): Response {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) throw new BlockedRequestError(`The remote agent response is too large (${declared} B)`);
  if (!res.body) return res;
  let seen = 0;
  const limited = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new BlockedRequestError(`The remote agent response exceeds ${max} B`));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * `fetch` that only reaches public addresses, follows same-origin redirects itself (re-checking
 * each hop; cross-origin redirects are refused, so credentials never leave the origin) and limits
 * response sizes.
 */
export function guardedFetch(base: typeof fetch, opts: NetGuardOptions = {}): typeof fetch {
  const maxRedirects = opts.maxRedirects ?? 3;
  const maxBytes = opts.maxResponseBytes ?? 8 * 1024 * 1024;
  return async (input, init) => {
    let url = await assertPublicUrl(input instanceof Request ? input.url : String(input), opts);
    const origin = url.origin;
    let req: RequestInit = { ...(init ?? {}), redirect: 'manual' };
    if (input instanceof Request && !init) req = { method: input.method, headers: input.headers, body: input.body, redirect: 'manual', ...(input.body ? { duplex: 'half' } : {}) } as RequestInit;
    for (let hop = 0; ; hop++) {
      const res = await base(url.toString(), req);
      if (!REDIRECTS.has(res.status)) return limitResponse(res, maxBytes);
      const location = res.headers.get('location');
      if (!location) return limitResponse(res, maxBytes);
      if (hop >= maxRedirects) throw new BlockedRequestError('Too many redirects');
      const next = new URL(location, url);
      if (next.origin !== origin) throw new BlockedRequestError(`The remote agent redirects to another host (${next.host}); the connection is blocked`);
      url = await assertPublicUrl(next, opts);
      if (res.status === 303) req = { ...req, method: 'GET', body: null };
    }
  };
}
