import type { AuthTokenResponse } from '@hive/contracts';
import { platform } from '@/platform';
import { api, apiUrl } from './api';

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

/**
 * Google sign-in.
 * - browser: full-page redirect; the server sets an httpOnly cookie and redirects back.
 * - desktop/mobile: system browser → server → loopback/deep link with a one-time code →
 *   POST /auth/exchange (with PKCE verifier) → bearer token in secure storage.
 */
export async function loginWithGoogle(returnTo = window.location.pathname + window.location.search): Promise<void> {
  if (!platform.isNative) {
    window.location.href = apiUrl('/auth/google/start', { returnTo });
    return;
  }
  const { verifier, challenge } = await pkcePair();
  const cb = await platform.prepareAuthCallback();
  const client = platform.kind === 'mobile' ? 'mobile' : 'desktop';
  // kept in the app store: a hive5://auth code that arrives after a relaunch can still be exchanged
  await platform.savePendingLogin(verifier);
  await platform.openExternal(platform.absoluteUrl(`/auth/google/start?client=${client}&redirect=${encodeURIComponent(cb.redirectUri)}&challenge=${challenge}`));
  const result = await cb.result;
  if ('error' in result) {
    if (result.error !== 'timeout') await platform.savePendingLogin(null);
    throw new Error(loginErrorMessage(result.error));
  }
  await exchangeCode(result.code, verifier);
}

async function exchangeCode(code: string, verifier: string): Promise<void> {
  const res = await api.post<AuthTokenResponse>('/auth/exchange', { code, verifier });
  await platform.savePendingLogin(null);
  await platform.setToken(res.token);
}

/**
 * Native: finish a login whose hive5://auth link arrived outside the waiting login (cold start,
 * relaunch). Calls `onDone` after a successful exchange; returns an unsubscribe function.
 */
export function watchLateNativeLogin(onDone: (error?: string) => void): () => void {
  if (!platform.isNative) return () => {};
  return platform.onLateAuthCallback((cb) => {
    void (async () => {
      if ('error' in cb) return onDone(loginErrorMessage(cb.error));
      const verifier = await platform.pendingLoginVerifier();
      if (!verifier) return onDone(loginErrorMessage('timeout'));
      try {
        await exchangeCode(cb.code, verifier);
        onDone();
      } catch (err) {
        onDone(err instanceof Error ? err.message : String(err));
      }
    })();
  });
}

export async function devLogin(email: string, name?: string): Promise<void> {
  const client = platform.isNative ? (platform.kind === 'mobile' ? 'mobile' : 'desktop') : 'web';
  const res = await api.post<AuthTokenResponse>('/auth/dev-login', { email, ...(name ? { name } : {}), client });
  if (platform.isNative) await platform.setToken(res.token);
}

export async function logout(): Promise<void> {
  await api.post('/auth/logout').catch(() => {});
  await platform.setToken(null);
}

export function loginErrorMessage(code: string): string {
  switch (code) {
    case 'not_allowed':
      return 'To konto Google nie ma dostępu do tego serwera Hive5.';
    case 'unverified':
      return 'Adres e-mail konta Google nie jest zweryfikowany.';
    case 'timeout':
      return 'Logowanie trwało zbyt długo. Spróbuj ponownie.';
    case 'cancelled':
    case 'access_denied':
      return 'Logowanie zostało anulowane.';
    default:
      return 'Logowanie nie powiodło się. Spróbuj ponownie.';
  }
}
