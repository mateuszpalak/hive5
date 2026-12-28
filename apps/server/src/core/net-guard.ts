import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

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
  ['::', 96],
  ['::ffff:0:0', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked6.addSubnet(net, prefix, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return blocked.check(ip, 'ipv4');
  if (kind === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    return blocked6.check(ip, 'ipv6');
  }
  return true;
}

export class BlockedRequestError extends Error {
  override name = 'BlockedRequestError';
}

export class UnresolvedHostError extends BlockedRequestError {
  override name = 'UnresolvedHostError';
}

export interface NetGuardOptions {
  allowedPrivateHosts?: readonly string[];
  lookup?: (host: string) => Promise<string[]>;
  maxRedirects?: number;
  maxResponseBytes?: number;
  requireHttps?: boolean;
  allowlistVariable?: string;
  peer?: string;
}

const DEFAULT_PEER = 'The remote server';

const defaultLookup = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

const bareHost = (hostname: string): string => hostname.replace(/^\[|\]$/g, '').toLowerCase();

export const isAllowedPrivateHost = (url: URL, allowedPrivateHosts: readonly string[] = []): boolean => allowedPrivateHosts.includes(bareHost(url.hostname));

type AddressRules = Pick<NetGuardOptions, 'allowedPrivateHosts' | 'lookup' | 'requireHttps' | 'allowlistVariable'>;

const allowlistHint = (opts: AddressRules): string => (opts.allowlistVariable ? `; a server administrator can allow the host with ${opts.allowlistVariable}` : '');

export async function resolvePublicHost(host: string, opts: AddressRules): Promise<string[]> {
  const addresses = isIP(host) ? [host] : await (opts.lookup ?? defaultLookup)(host).catch(() => [] as string[]);
  if (!addresses.length) throw new UnresolvedHostError(`Cannot resolve the address ${host}`);
  if (!opts.allowedPrivateHosts?.includes(host) && addresses.some(isPrivateAddress))
    throw new BlockedRequestError(`The address ${host} points to a private or local network; the connection is blocked${allowlistHint(opts)}`);
  return addresses;
}

export async function assertPublicUrl(raw: string | URL, opts: AddressRules = {}): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedRequestError('Only http(s) addresses are allowed');
  if (url.username || url.password) throw new BlockedRequestError('The address cannot contain login data');
  if (isAllowedPrivateHost(url, opts.allowedPrivateHosts)) return url;
  if (opts.requireHttps && url.protocol !== 'https:') throw new BlockedRequestError(`The address needs https${allowlistHint(opts)}`);
  await resolvePublicHost(bareHost(url.hostname), opts);
  return url;
}

export function pinnedLookup(opts: AddressRules = {}): LookupFunction {
  return (hostname, options, callback) => {
    resolvePublicHost(bareHost(hostname), opts).then(
      (addresses) => {
        const usable = addresses.map((address) => ({ address, family: isIP(address) })).filter((a) => !options.family || a.family === Number(String(options.family).replace('IPv', '')));
        const first = usable[0];
        if (!first) callback(new UnresolvedHostError(`Cannot resolve the address ${hostname}`), '', 0);
        else if (options.all) callback(null, usable);
        else callback(null, first.address, first.family);
      },
      (err: Error) => callback(err, '', 0),
    );
  };
}

export function pinnedFetch(opts: AddressRules = {}): typeof fetch {
  const dispatcher = new Agent({ connect: { lookup: pinnedLookup(opts) } });
  return async (input, init) => {
    try {
      return await undiciFetch(input, { ...init, dispatcher });
    } catch (err) {
      if (err instanceof Error && err.cause instanceof BlockedRequestError) throw err.cause;
      throw err;
    }
  };
}

export function limitResponse(res: Response, max: number, peer = DEFAULT_PEER): Response {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) throw new BlockedRequestError(`${peer} sent a response that is too large (${declared} B)`);
  if (!res.body) return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
  let seen = 0;
  const limited = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new BlockedRequestError(`${peer} sent a response that exceeds ${max} B`));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function guardedFetch(opts: NetGuardOptions = {}, base: typeof fetch = pinnedFetch(opts)): typeof fetch {
  const peer = opts.peer ?? DEFAULT_PEER;
  const maxRedirects = opts.maxRedirects ?? 3;
  const maxBytes = opts.maxResponseBytes ?? 8 * 1024 * 1024;
  return async (input, init) => {
    let url = await assertPublicUrl(input instanceof Request ? input.url : String(input), opts);
    const origin = url.origin;
    let req: RequestInit = { ...(init ?? {}), redirect: 'manual' };
    if (input instanceof Request && !init) req = { method: input.method, headers: input.headers, body: input.body, redirect: 'manual', ...(input.body ? { duplex: 'half' } : {}) } as RequestInit;
    for (let hop = 0; ; hop++) {
      const res = await base(url.toString(), req);
      if (!REDIRECTS.has(res.status) || init?.redirect === 'manual') return limitResponse(res, maxBytes, peer);
      const location = res.headers.get('location');
      if (!location) return limitResponse(res, maxBytes, peer);
      if (hop >= maxRedirects) throw new BlockedRequestError('Too many redirects');
      const next = new URL(location, url);
      if (next.origin !== origin) throw new BlockedRequestError(`${peer} redirects to another host (${next.host}); the connection is blocked`);
      url = await assertPublicUrl(next, opts);
      if (res.status === 303) req = { ...req, method: 'GET', body: null };
    }
  };
}
