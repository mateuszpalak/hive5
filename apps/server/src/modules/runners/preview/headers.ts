import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import { SESSION_COOKIE } from '@hive/contracts';

const REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'accept-encoding',
  'cache-control',
  'content-type',
  'content-encoding',
  'content-language',
  'content-length',
  'if-match',
  'if-none-match',
  'if-modified-since',
  'if-unmodified-since',
  'if-range',
  'last-event-id',
  'pragma',
  'range',
  'rsc',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'sec-websocket-extensions',
  'sec-websocket-key',
  'sec-websocket-protocol',
  'sec-websocket-version',
  'user-agent',
  'x-csrf-token',
  'x-csrftoken',
  'x-requested-with',
  'x-xsrf-token',
]);
const REQUEST_HEADER_PREFIXES = ['next-', 'hx-', 'turbo-', 'x-inertia', 'x-livewire', 'x-trpc-', 'trpc-', 'x-sveltekit-', 'x-nuxt-', 'x-remix-', 'x-tsr-'];

const CONNECTION_HEADERS = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
const RESPONSE_HEADERS_NOT_FOR_THE_BROWSER = new Set([
  ...CONNECTION_HEADERS,
  'alt-svc',
  'clear-site-data',
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'access-control-expose-headers',
  'access-control-max-age',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'nel',
  'origin-agent-cluster',
  'referrer-policy',
  'report-to',
  'reporting-endpoints',
  'service-worker-allowed',
  'strict-transport-security',
  'x-frame-options',
]);

export const PREVIEW_COOKIE = 'hive5_preview';
const ACCESS_PROXY_COOKIES = /^(CF_|_oauth2_proxy|authelia_|authentik_|tailscale)/i;
const APP_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const accessCookieName = (secure: boolean) => (secure ? `__Host-${PREVIEW_COOKIE}` : PREVIEW_COOKIE);

const isReservedCookie = (name: string) => [PREVIEW_COOKIE, `__Host-${PREVIEW_COOKIE}`, SESSION_COOKIE].includes(name);

function cookiePairs(header: string | undefined): { name: string; value: string }[] {
  return (header ?? '').split(';').flatMap((part) => {
    const at = part.indexOf('=');
    return at < 0 ? [] : [{ name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() }];
  });
}

export function cookieValues(header: string | undefined, name: string): string[] {
  return cookiePairs(header).flatMap((c) => (c.name === name ? [c.value] : []));
}

export function appOrigin(appPort: number): string {
  return `http://127.0.0.1:${appPort}`;
}

export function requestHeadersForApp(headers: IncomingHttpHeaders, appPort: number): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && (REQUEST_HEADERS.has(name) || REQUEST_HEADER_PREFIXES.some((p) => name.startsWith(p)))) out[name] = value;
  }
  out['host'] = new URL(appOrigin(appPort)).host;
  if (headers.origin !== undefined) out['origin'] = appOrigin(appPort);
  if (headers.authorization && /^bearer /i.test(headers.authorization)) out['authorization'] = headers.authorization;
  const cookies = cookiePairs(headers.cookie).filter((c) => !isReservedCookie(c.name) && !ACCESS_PROXY_COOKIES.test(c.name));
  if (cookies.length) out['cookie'] = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return out;
}

function appCookies(setCookie: string[]): string[] {
  return setCookie.flatMap((cookie) => {
    const [pair = '', ...attributes] = cookie.split(';');
    if (isReservedCookie(pair.split('=')[0]!.trim())) return [];
    return [[pair, ...attributes.filter((a) => !/^\s*domain\s*(=|$)/i.test(a))].join(';')];
  });
}

export function locationInPreview(location: string, appPort: number): string {
  if (!URL.canParse(location)) return location;
  const url = new URL(location);
  const inApp = url.protocol === 'http:' && APP_HOSTS.has(url.hostname) && Number(url.port || 80) === appPort;
  return inApp ? `/${`${url.pathname}${url.search}${url.hash}`.replace(/^\/+/, '')}` : location;
}

export function responseHeadersForBrowser(headers: IncomingHttpHeaders, appPort: number): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined && !RESPONSE_HEADERS_NOT_FOR_THE_BROWSER.has(name)) out[name] = value;
  if (headers['set-cookie']) out['set-cookie'] = appCookies(headers['set-cookie']);
  if (headers.location) out['location'] = locationInPreview(headers.location, appPort);
  out['content-security-policy'] = [headers['content-security-policy'], "frame-ancestors 'self'"].filter(Boolean).join(', ');
  out['cache-control'] = /no-store/i.test(headers['cache-control'] ?? '') ? 'no-store' : 'private, no-cache';
  out['cross-origin-opener-policy'] = 'same-origin';
  out['cross-origin-resource-policy'] = 'same-origin';
  out['origin-agent-cluster'] = '?1';
  out['referrer-policy'] = 'same-origin';
  out['x-frame-options'] = 'SAMEORIGIN';
  out['x-robots-tag'] = 'noindex';
  return out;
}
