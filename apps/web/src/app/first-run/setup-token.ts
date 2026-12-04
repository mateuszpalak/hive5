import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import { platform } from '@/platform';

/**
 * PLQ-527: the setup token typed in the VPS step has to survive the page reload that switches
 * the app to the new server (the desktop webview's CSP is built per page load, PLQ-420). It is
 * kept in `sessionStorage` for that one server only and removed once the admin exists; it is a
 * one-time token the server stops accepting after the first account.
 */
const KEY = 'hive5.pendingSetupToken';

/**
 * Where a known setup token came from: a setup link from the installer, the app itself, or read
 * over SSH by the VPS wizard (PLQ-588; never revealed in the form, like one read there, PLQ-585).
 */
export type SetupTokenSource = 'link' | 'app' | 'ssh';
export interface KnownSetupToken {
  token: string;
  from: SetupTokenSource;
  /** `ssh`: the SSH host it was read from (the host runner offer after setup uses it too) */
  host?: string;
}

export function looksLikeSetupToken(token: string): boolean {
  return token.startsWith(SETUP_TOKEN_PREFIX) && token.length > SETUP_TOKEN_PREFIX.length;
}

export function savePendingSetupToken(serverUrl: string, token: string, from: SetupTokenSource = 'app', host?: string): void {
  try {
    const value = from === 'app' ? { serverUrl, token } : from === 'ssh' ? { serverUrl, token, from, host } : { serverUrl, token, from };
    sessionStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // storage blocked: the admin step asks for the token again
  }
}

export function clearPendingSetupToken(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}

function pendingSetupToken(serverUrl: string): KnownSetupToken | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { serverUrl?: unknown; token?: unknown; from?: unknown; host?: unknown };
    if (value.serverUrl !== serverUrl || typeof value.token !== 'string') return null;
    if (value.from === 'ssh' && typeof value.host === 'string') return { token: value.token, from: 'ssh', host: value.host };
    return { token: value.token, from: value.from === 'link' ? 'link' : 'app' };
  } catch {
    return null;
  }
}

/**
 * A setup token this app already knows for the current server: one from a setup link, the one
 * typed in the VPS step, or the desktop's local server's (only while the app is connected to that
 * local server). Null otherwise.
 */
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

/**
 * PLQ-583 (D64): the setup link the server installer prints, `https://<server>/#setup=<token>`.
 * The token rides in the fragment, which the browser never sends to the server or a proxy. Returns
 * the token when the fragment holds a well-formed one, null otherwise.
 */
export function readSetupFragment(hash: string): string | null {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!fragment) return null;
  const token = new URLSearchParams(fragment).get('setup')?.trim();
  return token && looksLikeSetupToken(token) ? token : null;
}

/**
 * Browser only, once at startup and before the router reads the address: takes the setup token out
 * of a setup link, keeps it for the sign-in page of this server (sessionStorage, like the VPS
 * step) and removes the fragment from the address bar and from this history entry
 * (`history.replaceState`), so it is not left on screen, in a bookmark or in Back / Forward.
 * Returns whether a setup link was consumed.
 */
export function consumeSetupLinkFromLocation(): boolean {
  if (platform.isNative || typeof window === 'undefined') return false;
  const { hash, pathname, search } = window.location;
  if (!/(^#|&)setup=/.test(hash)) return false;
  const token = readSetupFragment(hash);
  // a malformed link is cleared as well: whatever it held stays out of the address bar
  window.history.replaceState(window.history.state, '', `${pathname}${search}`);
  if (!token) return false;
  savePendingSetupToken(platform.serverUrl(), token, 'link');
  return true;
}
