import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import { platform } from '@/platform';

/**
 * PLQ-527: the setup token typed in the VPS step has to survive the page reload that switches
 * the app to the new server (the desktop webview's CSP is built per page load, PLQ-420). It is
 * kept in `sessionStorage` for that one server only and removed once the admin exists; it is a
 * one-time token the server stops accepting after the first account.
 */
const KEY = 'hive5.pendingSetupToken';

export function looksLikeSetupToken(token: string): boolean {
  return token.startsWith(SETUP_TOKEN_PREFIX) && token.length > SETUP_TOKEN_PREFIX.length;
}

export function savePendingSetupToken(serverUrl: string, token: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ serverUrl, token }));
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

function pendingSetupToken(serverUrl: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as { serverUrl?: unknown; token?: unknown };
    return value.serverUrl === serverUrl && typeof value.token === 'string' ? value.token : null;
  } catch {
    return null;
  }
}

/**
 * A setup token this app already knows for the current server: the one typed in the VPS step, or
 * the desktop's local server's (only while the app is connected to that local server). Null otherwise.
 */
export async function knownSetupToken(): Promise<string | null> {
  const serverUrl = platform.serverUrl();
  const pending = pendingSetupToken(serverUrl);
  if (pending) return pending;
  if (!platform.localServer.available || !serverUrl) return null;
  const status = await platform.localServer.status();
  if (!('url' in status) || status.url !== serverUrl) return null;
  return platform.localServer.setupToken();
}
