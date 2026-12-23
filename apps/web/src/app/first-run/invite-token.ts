import { findInviteToken } from '@hive/contracts';
import { platform } from '@/platform';

const KEY = 'hive5.pendingInviteToken';

export function savePendingInviteToken(serverUrl: string, token: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ serverUrl, token }));
  } catch {}
}

export function clearPendingInviteToken(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}

export function pendingInviteToken(): string | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { serverUrl?: unknown; token?: unknown } | null;
    return value && value.serverUrl === platform.serverUrl() && typeof value.token === 'string' ? value.token : null;
  } catch {
    return null;
  }
}

export function consumeInviteLinkFromLocation(): boolean {
  if (platform.isNative || typeof window === 'undefined') return false;
  const { hash, pathname, search } = window.location;
  if (!/(^#|&)invite=/.test(hash)) return false;
  const token = findInviteToken(hash);
  window.history.replaceState(window.history.state, '', `${pathname}${search}`);
  if (!token) return false;
  savePendingInviteToken(platform.serverUrl(), token);
  return true;
}
