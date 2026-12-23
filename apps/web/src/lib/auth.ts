import { authTokenResponseSchema } from '@hive/contracts';
import { setupStatusResponseSchema, type AuthTokenResponse, type SetupStatusResponse } from '@hive/contracts';
import { platform } from '@/platform';
import { api, ApiError, apiUrl } from './api';
import { libMessages } from './messages';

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

export async function loginWithGoogle(returnTo = window.location.pathname + window.location.search): Promise<void> {
  if (!platform.isNative) {
    window.location.href = apiUrl('/auth/google/start', { returnTo });
    return;
  }
  const { verifier, challenge } = await pkcePair();
  const cb = await platform.prepareAuthCallback();
  const client = platform.kind === 'mobile' ? 'mobile' : 'desktop';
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
  const res = await api.post('/auth/exchange', { code, verifier }, authTokenResponseSchema);
  await platform.savePendingLogin(null);
  await platform.setToken(res.token);
}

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

function sessionClient(): 'web' | 'desktop' | 'mobile' {
  return platform.isNative ? (platform.kind === 'mobile' ? 'mobile' : 'desktop') : 'web';
}

async function keepSession(res: AuthTokenResponse): Promise<void> {
  if (platform.isNative) await platform.setToken(res.token);
}

export async function devLogin(email: string, name?: string): Promise<void> {
  await keepSession(await api.post('/auth/dev-login', { email, ...(name ? { name } : {}), client: sessionClient() }, authTokenResponseSchema));
}

export async function passwordLogin(email: string, password: string, inviteToken: string | null = null): Promise<void> {
  await keepSession(await api.post('/api/auth/password', { email, password, ...(inviteToken ? { inviteToken } : {}), client: sessionClient() }, authTokenResponseSchema));
}

export async function passwordSignup(body: { email: string; name: string; password: string; inviteToken: string }): Promise<void> {
  await keepSession(await api.post('/api/auth/signup', { ...body, client: sessionClient() }, authTokenResponseSchema));
}

export async function setupFirstAdmin(body: { token: string; email: string; name: string; password: string }): Promise<void> {
  await keepSession(await api.post('/api/setup/admin', { ...body, client: sessionClient() }, authTokenResponseSchema));
}

export async function fetchSetupStatus(): Promise<SetupStatusResponse> {
  try {
    return await api.get('/api/setup', setupStatusResponseSchema, { noOrg: true });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { needsSetup: false };
    throw err;
  }
}

export async function logout(): Promise<void> {
  await api.post('/auth/logout').catch(() => {});
  await platform.setToken(null);
}

export function loginErrorMessage(code: string): string {
  const { t } = libMessages;
  switch (code) {
    case 'not_allowed':
      return t('login.notAllowed');
    case 'unverified':
      return t('login.unverified');
    case 'timeout':
      return t('login.timeout');
    case 'cancelled':
    case 'access_denied':
      return t('login.cancelled');
    default:
      return t('login.failed');
  }
}
