import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import { platform } from '@/platform';

const pendingKey = (serverUrl: string) => `hive5.pendingSetupToken:${serverUrl}`;

export type SetupTokenSource = 'link' | 'app' | 'ssh';
export interface KnownSetupToken {
  token: string;
  from: SetupTokenSource;
  host?: string;
}

export function looksLikeSetupToken(token: string): boolean {
  return token.startsWith(SETUP_TOKEN_PREFIX) && token.length > SETUP_TOKEN_PREFIX.length;
}

export function savePendingSetupToken(serverUrl: string, token: string, from: SetupTokenSource = 'app', host?: string): void {
  try {
    const value = from === 'app' ? { token } : from === 'ssh' ? { token, from, host } : { token, from };
    sessionStorage.setItem(pendingKey(serverUrl), JSON.stringify(value));
  } catch {}
}

export function clearPendingSetupToken(serverUrl: string): void {
  try {
    sessionStorage.removeItem(pendingKey(serverUrl));
  } catch {}
}

function pendingSetupToken(serverUrl: string): KnownSetupToken | null {
  try {
    const raw = sessionStorage.getItem(pendingKey(serverUrl));
    if (!raw) return null;
    const value = JSON.parse(raw) as { token?: unknown; from?: unknown; host?: unknown };
    if (typeof value.token !== 'string') return null;
    if (value.from === 'ssh' && typeof value.host === 'string') return { token: value.token, from: 'ssh', host: value.host };
    return { token: value.token, from: value.from === 'link' ? 'link' : 'app' };
  } catch {
    return null;
  }
}

export async function knownSetupToken(): Promise<KnownSetupToken | null> {
  const serverUrl = platform.serverUrl();
  const pending = pendingSetupToken(serverUrl);
  if (pending) return pending;
  if (!platform.localServer.available || !serverUrl) return null;
  const status = await platform.localServer.status();
  if (!('url' in status) || status.url !== serverUrl) return null;
  const local = await platform.localServer.setupToken();
  return local ? { token: local, from: 'app' } : null;
}

export function readSetupFragment(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!fragment) return null;
  const token = new URLSearchParams(fragment).get('setup')?.trim();
  return token && looksLikeSetupToken(token) ? token : null;
}

export function consumeSetupLinkFromLocation(): boolean {
  if (platform.isNative || typeof window === 'undefined') return false;
  const { hash, pathname, search } = window.location;
  if (!/(^#|&)setup=/.test(hash)) return false;
  const token = readSetupFragment(hash);
  window.history.replaceState(window.history.state, '', `${pathname}${search}`);
  if (!token) return false;
  savePendingSetupToken(platform.serverUrl(), token, 'link');
  return true;
}
