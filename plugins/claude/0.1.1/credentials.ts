import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProviderAccountStatus } from '@hive/contracts';

export const CREDENTIALS_FILE = '.credentials.json';
export const ACCOUNT_FILE = '.claude.json';

interface StoredOauth {
  accessToken?: unknown;
  refreshToken?: unknown;
  expiresAt?: unknown;
  refreshTokenExpiresAt?: unknown;
  subscriptionType?: unknown;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function errnoCode(err: unknown): string | null {
  return err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : null;
}

async function readJson(path: string): Promise<{ ok: true; value: unknown } | { ok: false; missing: boolean; denied: boolean }> {
  try {
    return { ok: true, value: JSON.parse(await readFile(path, 'utf8')) as unknown };
  } catch (err) {
    const code = errnoCode(err);
    return { ok: false, missing: code === 'ENOENT', denied: code === 'EACCES' || code === 'EPERM' };
  }
}

const PLAN_LABEL: Record<string, string> = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', free: 'Free' };

export function planLabel(subscriptionType: string | undefined): string | undefined {
  if (!subscriptionType) return undefined;
  return PLAN_LABEL[subscriptionType.toLowerCase()] ?? subscriptionType;
}

export async function readAccountStatus(configDir: string, now = Date.now()): Promise<ProviderAccountStatus> {
  const checkedAt = new Date(now).toISOString();
  const creds = await readJson(join(configDir, CREDENTIALS_FILE));
  if (!creds.ok && creds.denied) {
    return { provider: 'claude', connected: true, checkedAt };
  }
  if (!creds.ok) {
    return creds.missing
      ? { provider: 'claude', connected: false, checkedAt }
      : { provider: 'claude', connected: false, error: 'The Claude login file is damaged: sign in again.', checkedAt };
  }
  const oauth = (creds.value as { claudeAiOauth?: StoredOauth } | null)?.claudeAiOauth;
  const refreshToken = str(oauth?.refreshToken);
  const accessToken = str(oauth?.accessToken);
  const refreshExpires = num(oauth?.refreshTokenExpiresAt);
  const accessExpires = num(oauth?.expiresAt);
  const usableRefresh = refreshToken !== undefined && (refreshExpires === null || refreshExpires > now);
  const usableAccess = accessToken !== undefined && (accessExpires === null || accessExpires > now);
  if (!usableRefresh && !usableAccess) {
    return {
      provider: 'claude',
      connected: false,
      ...(oauth ? { error: 'The Claude login has expired: connect the account again.' } : {}),
      checkedAt,
    };
  }

  const accountFile = await readJson(join(configDir, ACCOUNT_FILE));
  const oauthAccount = accountFile.ok ? (accountFile.value as { oauthAccount?: Record<string, unknown> } | null)?.oauthAccount : undefined;
  const email = str(oauthAccount?.['emailAddress']);
  const organization = str(oauthAccount?.['organizationName']);
  const plan = planLabel(str(oauth?.subscriptionType));
  const account = { ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(organization ? { organization } : {}) };
  return { provider: 'claude', connected: true, ...(Object.keys(account).length ? { account } : {}), checkedAt };
}

export async function removeCredentials(configDir: string): Promise<void> {
  await rm(join(configDir, CREDENTIALS_FILE), { force: true });
}
