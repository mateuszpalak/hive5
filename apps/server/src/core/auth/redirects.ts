export const APP_SCHEME = 'hive5';

export function isAllowedNativeRedirect(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol === `${APP_SCHEME}:`) return true;
  if (url.protocol !== 'http:' || !url.port) return false;
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

export function safeReturnTo(value: unknown, baseUrl = 'http://hive.invalid'): string {
  if (typeof value !== 'string' || value.length > 500) return '/';
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\x00-\x1f\x7f]/.test(value) || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  let url: URL;
  try {
    const base = new URL(baseUrl);
    url = new URL(value, base);
    if (url.origin !== base.origin) return '/';
  } catch {
    return '/';
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
