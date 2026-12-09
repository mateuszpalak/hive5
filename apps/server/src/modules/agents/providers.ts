import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import {
  isApiErrorCode,
  type ApiErrorCode,
  type Id,
  type ProviderAccountStatus,
  type ProviderDeviceLogin,
  type ProviderLimits,
  type LimitsScope,
  type ProviderLimitsOrigin,
  type ProvidersService,
} from '@hive/contracts';
import type { ProviderManifest, ProviderPlugin, ProviderUserContext } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError, notFound, sm } from '../../sdk.ts';
import { SLUG_RE, type ProviderInfo } from './types.ts';

/** Providers announced in the UI while their plugin is not on this server (plugins/codex since PLQ-427). */
export const COMING_SOON_PROVIDERS: ProviderInfo[] = [
  {
    id: 'codex',
    name: 'Codex',
    description: 'Agents on a ChatGPT/OpenAI account (Codex CLI). The Codex plugin is not installed on this server.',
    version: '',
    latestVersion: '',
    versions: [],
    updateAvailable: false,
    available: false,
    status: 'coming_soon',
    login: 'cli_code',
    models: [],
    changelog: [],
  },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProvidersServiceImpl extends ProvidersService {
  info(): Promise<ProviderInfo[]>;
  /** `info()` plus the org's marketplace state of each provider (`installed`, catalog `icon`) */
  infoForOrg(orgId: Id): Promise<ProviderInfo[]>;
  /** activate the newest available plugin version (hot swap) */
  update(provider: string, actingUserId: Id, orgId: Id): Promise<ProviderInfo>;
  userContext(userId: Id, provider: string, signal?: AbortSignal): ProviderUserContext;
  /**
   * PLQ-576: the login stored on the server (the provider plugin's own check). Only for runs that
   * execute on the server (the transitional server runtime, removed with PLQ-575); everything else
   * asks `status`, which outside the transitional mode answers from the person's devices.
   */
  serverStatus(userId: Id, provider: string): Promise<ProviderAccountStatus>;
  /** PLQ-576 (D60): who of these people still has a login stored on the server, per installed provider */
  serverLoginsOf(userIds: Id[]): Promise<{ provider: string; userIds: Id[] }[]>;
  plugin(provider: string): Promise<ProviderPlugin>;
}

/** Errors thrown by provider plugins carry Polish, user-facing messages. */
export function providerError(err: unknown, status = 400): HttpError {
  if (err instanceof HttpError) return err;
  const e = err as { name?: string; message?: string; code?: string };
  if (e?.name === 'LimitsUnavailableError') return new HttpError(503, 'limits_unavailable', e.message ?? 'Limits are temporarily unavailable');
  if (e?.name === 'ClaudeCliMissingError' || e?.name === 'CodexCliMissingError') return new HttpError(503, 'provider_cli_missing', e.message ?? 'The provider CLI is missing');
  return new HttpError(status, providerErrorCode(e?.code), e?.message || 'Provider error');
}

/** A plugin's own error code (e.g. LoginError `bad_code`) becomes `provider_<code>` when the wire knows it. */
function providerErrorCode(code: unknown): ApiErrorCode {
  const prefixed = typeof code === 'string' ? `provider_${code}` : '';
  return isApiErrorCode(prefixed) ? prefixed : 'provider_error';
}

/** a stored snapshot older than this is shown as stale */
const SNAPSHOT_FRESH_MS = 30 * 60_000;

/** Name of a provider in messages (the same as `providerLabel` in runner.ts). */
const label = (provider: string): string => (provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude' : provider);

/**
 * PLQ-576 (D60): "has an account" from the person's own devices. A device that reported a login
 * counts; one that never reported (a Hive5 app older than PLQ-576) counts too, because the device
 * checks its own login when the run starts there (as device runs always did). No `error` text: the
 * UI says why from `devices` (none, or none signed in) in the viewer's language. Pure: tested alone.
 */
export function accountFromDevices(provider: string, devices: ProviderDeviceLogin[], checkedAt: string): ProviderAccountStatus {
  const loggedIn = devices.find((d) => d.loggedIn === true);
  const unknown = devices.find((d) => d.loggedIn === null);
  const connected = Boolean(loggedIn ?? unknown);
  const account = loggedIn?.account;
  return {
    provider,
    connected,
    ...(account ? { account } : {}),
    checkedAt,
    source: 'devices',
    devices,
  };
}

export function createProvidersService(ctx: ModuleContext): ProvidersServiceImpl {
  /** D60 h2: the transitional server mode keeps today's server logins; otherwise the server keeps none */
  const legacy = (): boolean => ctx.config.modules.legacyServerRuntime;

  async function deviceLogins(userId: Id, provider: string): Promise<ProviderDeviceLogin[]> {
    const runners = ctx.services.optional('runners');
    if (!runners?.providerLogins) return [];
    return runners.providerLogins(userId, provider).catch((err: unknown) => {
      ctx.log.warn({ err, userId, provider }, 'reading the device provider logins failed');
      return [];
    });
  }

  /** a login is stored on the server: the provider's folder of this person has anything in it (never runs the provider) */
  async function hasServerLogin(userId: Id, provider: string): Promise<boolean> {
    try {
      return (await readdir(configDir(userId, provider))).length > 0;
    } catch {
      return false;
    }
  }

  /**
   * PLQ-619 (D85): limits belong to the provider account, not to the person: one person may sign in
   * to different Claude accounts on different devices. The key is the account the device reports
   * (`email:<address>`), the device itself when it reported none (`device:<id>`), `server` for the
   * server's own login (D60 h2) and `unknown` for a reading without a known runner. `''` is a reading
   * stored before PLQ-619 (one per person, possibly mixed): used until a keyed one replaces it.
   */
  async function accountOfDevice(userId: Id, provider: string, deviceId: Id): Promise<{ key: string; name: string }> {
    const login = (await deviceLogins(userId, provider)).find((d) => d.deviceId === deviceId);
    const email = login?.loggedIn === true ? login.account?.email?.trim().toLowerCase() : undefined;
    return { key: email ? `email:${email}` : `device:${deviceId}`, name: login?.name ?? '' };
  }

  /** the run's runner: a device, the server, or not placed yet (`my-device` while it waits for any device) */
  async function runnerOf(runId: Id | undefined): Promise<{ kind: 'device'; deviceId: Id } | { kind: 'server' } | null> {
    if (!runId || !UUID_RE.test(runId)) return null;
    const [row] = await ctx.db<{ runner: string }[]>`SELECT runner FROM agent_runs WHERE id = ${runId}`.catch(() => []);
    if (!row) return null;
    if (row.runner.startsWith('device:')) return { kind: 'device', deviceId: row.runner.slice('device:'.length) };
    return row.runner === 'server' ? { kind: 'server' } : null;
  }

  /** the account a reading belongs to, and where it came from (PLQ-576: the run's runner) */
  async function accountOfRun(userId: Id, provider: string, runId: Id | undefined): Promise<{ key: string; origin?: ProviderLimitsOrigin }> {
    const runner = await runnerOf(runId);
    if (!runner) return { key: 'unknown' };
    if (runner.kind === 'server') return { key: 'server', origin: { kind: 'server' } };
    const account = await accountOfDevice(userId, provider, runner.deviceId);
    return { key: account.key, origin: { kind: 'device', deviceId: runner.deviceId, deviceName: account.name } };
  }

  async function saveSnapshot(userId: Id, provider: string, accountKey: string, limits: ProviderLimits, source: 'pull' | 'push'): Promise<void> {
    await ctx.db
      .begin(async (tx) => {
        await tx`
          INSERT INTO provider_limit_snapshots (user_id, provider, account_key, limits, source, updated_at)
          VALUES (${userId}, ${provider}, ${accountKey}, ${tx.json(limits as never)}, ${source}, now())
          ON CONFLICT (user_id, provider, account_key) DO UPDATE SET limits = EXCLUDED.limits, source = EXCLUDED.source, updated_at = now()`;
        // the reading stored before PLQ-619 mixed the person's accounts: the first keyed one replaces it
        if (accountKey !== '') await tx`DELETE FROM provider_limit_snapshots WHERE user_id = ${userId} AND provider = ${provider} AND account_key = ''`;
      })
      .catch((err: unknown) => ctx.log.warn({ err, userId, provider }, 'saving limits snapshot failed'));
  }

  type SnapshotRow = { userId: Id; accountKey: string; limits: ProviderLimits; updatedAt: string };
  const withStale = (r: SnapshotRow): ProviderLimits => ({ ...r.limits, stale: Date.now() - new Date(r.updatedAt).getTime() > SNAPSHOT_FRESH_MS });

  async function snapshotRows(userIds: Id[], provider: string): Promise<SnapshotRow[]> {
    if (!userIds.length) return [];
    return ctx.db<SnapshotRow[]>`
      SELECT user_id, account_key, limits, updated_at FROM provider_limit_snapshots
      WHERE provider = ${provider} AND user_id = ANY(${userIds}::uuid[])
      ORDER BY updated_at DESC`;
  }

  /**
   * One person's reading. With a run or a device: the freshest of that account's reading and the
   * readings whose account is not known (`unknown`, `''` from before PLQ-619); never a reading known
   * to be another account's (D9). A run not placed on a device yet reads as the person. Without a
   * scope: the freshest reading of any of the person's accounts.
   */
  async function readingOf(userId: Id, provider: string, rows: SnapshotRow[], scope: LimitsScope | undefined): Promise<ProviderLimits | null> {
    const own = rows.filter((r) => r.userId === userId);
    let key: string | null = null;
    if (scope?.deviceId) key = (await accountOfDevice(userId, provider, scope.deviceId)).key;
    else if (scope?.runId) {
      const runner = await runnerOf(scope.runId);
      if (runner?.kind === 'device') key = (await accountOfDevice(userId, provider, runner.deviceId)).key;
      else if (runner?.kind === 'server') key = 'server';
    }
    if (key === null) return own[0] ? withStale(own[0]) : null;
    // rows are newest first
    const row = own.find((r) => r.accountKey === key || r.accountKey === 'unknown' || r.accountKey === '');
    return row ? withStale(row) : null;
  }

  const isKnownSoon = (id: string) => COMING_SOON_PROVIDERS.some((p) => p.id === id) && ctx.plugins.available(id).length === 0;

  async function plugin(provider: string): Promise<ProviderPlugin> {
    if (!SLUG_RE.test(provider)) throw notFound(sm('unknownProvider'));
    if (isKnownSoon(provider)) throw new HttpError(400, 'provider_coming_soon', sm('providerWillAvailableSoon'));
    if (ctx.plugins.available(provider).length === 0) await ctx.plugins.scan();
    const versions = ctx.plugins.available(provider);
    if (versions.length === 0 || versions[0]!.manifest.kind !== 'provider') throw notFound(sm('providerNotInstalled', { provider }));
    try {
      return await ctx.plugins.getProvider(provider);
    } catch (err) {
      ctx.log.error({ err, provider }, 'loading provider plugin failed');
      throw new HttpError(503, 'provider_unavailable', sm('couldNotLoadPlugin', { provider }));
    }
  }

  function configDir(userId: Id, provider: string): string {
    if (!UUID_RE.test(userId) || !SLUG_RE.test(provider)) throw new Error('Invalid user or provider');
    return join(ctx.config.dataDir, 'users', userId, provider);
  }

  function userContext(userId: Id, provider: string, signal?: AbortSignal): ProviderUserContext {
    return { userId, configDir: configDir(userId, provider), log: ctx.log.child({ provider, userId }), ...(signal ? { signal } : {}) };
  }

  async function statusOf(userId: Id, provider: string): Promise<ProviderAccountStatus> {
    if (isKnownSoon(provider)) return { provider, connected: false, error: 'Soon', checkedAt: new Date().toISOString() };
    const [devices, stored] = await Promise.all([deviceLogins(userId, provider), hasServerLogin(userId, provider)]);
    const serverLogin = { stored, allowed: legacy() };
    // D60: outside the transitional mode the server never asks the provider; the devices answer
    if (!legacy()) {
      await plugin(provider);
      return { ...accountFromDevices(provider, devices, new Date().toISOString()), serverLogin };
    }
    return { ...(await serverStatus(userId, provider)), source: 'server', devices, serverLogin };
  }

  async function serverStatus(userId: Id, provider: string): Promise<ProviderAccountStatus> {
    if (isKnownSoon(provider)) return { provider, connected: false, error: 'Soon', checkedAt: new Date().toISOString() };
    const p = await plugin(provider);
    try {
      return await p.status(userContext(userId, provider));
    } catch (err) {
      throw providerError(err, 500);
    }
  }

  /**
   * PLQ-576 (D60): delete the person's server login. In the transitional mode the plugin signs
   * out first (cancels a pending sign-in, resets its limits cache); otherwise the server does not
   * run the provider and only deletes the files.
   */
  async function removeServerLogin(userId: Id, provider: string): Promise<{ removed: boolean }> {
    if (!SLUG_RE.test(provider)) throw notFound(sm('unknownProvider'));
    const stored = await hasServerLogin(userId, provider);
    if (legacy()) {
      const p = await plugin(provider).catch(() => null);
      if (p) {
        try {
          await p.logout(userContext(userId, provider));
        } catch (err) {
          ctx.log.warn({ err, provider }, 'provider sign-out failed; deleting the server login anyway');
        }
      }
    }
    await rm(configDir(userId, provider), { recursive: true, force: true });
    if (stored) ctx.log.info({ userId, provider }, 'removed the server login (D60)');
    const now = await statusOf(userId, provider).catch(() => ({ provider, connected: false, checkedAt: new Date().toISOString() }));
    await notifyChanged(userId, provider, now);
    return { removed: stored };
  }

  async function notifyChanged(userId: Id, provider: string, status: ProviderAccountStatus): Promise<void> {
    await ctx.bus.emit('agent.provider.changed', { userId, provider, status }, { audience: { users: [userId] } });
  }

  async function info(): Promise<ProviderInfo[]> {
    await ctx.plugins.scan();
    const bySlug = new Map<string, ReturnType<typeof ctx.plugins.available>>();
    for (const v of ctx.plugins.available()) {
      if (v.manifest.kind !== 'provider') continue;
      bySlug.set(v.slug, [...(bySlug.get(v.slug) ?? []), v]);
    }
    const out: ProviderInfo[] = [];
    for (const [slug, versions] of bySlug) {
      const sorted = versions.map((v) => v.version).sort(semver.rcompare);
      const active = ctx.plugins.activeVersion(slug) ?? sorted[0]!;
      const manifest = (versions.find((v) => v.version === active) ?? versions[0]!).manifest as ProviderManifest;
      out.push({
        id: slug,
        name: manifest.name,
        description: manifest.description,
        version: active,
        latestVersion: sorted[0]!,
        versions: sorted,
        updateAvailable: semver.gt(sorted[0]!, active),
        available: manifest.provider.status !== 'coming_soon',
        status: manifest.provider.status,
        login: manifest.provider.login,
        models: manifest.provider.models,
        changelog: manifest.changelog,
        planMode: manifest.provider.planMode === true,
      });
    }
    out.sort((a, b) => (a.id === 'claude' ? -1 : b.id === 'claude' ? 1 : a.name.localeCompare(b.name)));
    for (const soon of COMING_SOON_PROVIDERS) if (!bySlug.has(soon.id)) out.push(soon);
    return out;
  }

  async function infoForOrg(orgId: Id): Promise<ProviderInfo[]> {
    const list = await info();
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return list.map((p) => ({ ...p, installed: p.available, icon: null }));
    let items: Awaited<ReturnType<typeof marketplace.list>>;
    try {
      items = await marketplace.list({ orgId, kind: 'provider' });
    } catch (err) {
      ctx.log.warn({ err, orgId }, 'marketplace list failed; providers shown as installed');
      return list.map((p) => ({ ...p, installed: p.available, icon: null }));
    }
    const bySlug = new Map(items.map((i) => [i.slug, i]));
    return list.map((p) => {
      const item = bySlug.get(p.id);
      return { ...p, installed: p.available && Boolean(item?.installed && item.installed.enabled !== false), icon: item?.icon ?? null };
    });
  }

  return {
    async list() {
      return (await info()).map((p) => ({ id: p.id, name: p.name, version: p.version, available: p.available }));
    },
    info,
    infoForOrg,
    plugin,
    userContext,
    configDir,
    status: statusOf,
    serverStatus,
    async startLogin(userId, provider) {
      const p = await plugin(provider);
      if (!legacy()) throw new HttpError(409, 'server_login_disabled', sm('serverLoginDisabled', { provider: label(provider) }));
      try {
        return await p.login.start(userContext(userId, provider));
      } catch (err) {
        throw providerError(err);
      }
    },
    async completeLogin(userId, provider, input) {
      const p = await plugin(provider);
      if (!legacy()) throw new HttpError(409, 'server_login_disabled', sm('serverLoginDisabled', { provider: label(provider) }));
      let status: ProviderAccountStatus;
      try {
        status = await p.login.complete(userContext(userId, provider), input);
      } catch (err) {
        throw providerError(err);
      }
      await notifyChanged(userId, provider, status);
      return status;
    },
    async logout(userId, provider) {
      await removeServerLogin(userId, provider);
    },
    removeServerLogin,
    async serverLoginsOf(userIds) {
      const out: { provider: string; userIds: Id[] }[] = [];
      for (const p of await info()) {
        if (!p.available) continue;
        const flags = await Promise.all(userIds.map((u) => hasServerLogin(u, p.id)));
        out.push({ provider: p.id, userIds: userIds.filter((_, i) => flags[i]) });
      }
      return out;
    },
    async limits(userId, provider, options): Promise<ProviderLimits> {
      // D60: limits come only from devices (pushed by their runs); the server reads no CLI login.
      // PLQ-620 (D85): one device's account is a stored reading too (the server cannot read it)
      if (!legacy() || options?.deviceId) {
        await plugin(provider);
        const scope = options?.deviceId ? { deviceId: options.deviceId } : undefined;
        return (await readingOf(userId, provider, await snapshotRows([userId], provider), scope)) ?? { provider, windows: [], fetchedAt: new Date().toISOString(), stale: false };
      }
      const p = await plugin(provider);
      try {
        const pulled = await p.limits(userContext(userId, provider), options);
        const limits: ProviderLimits = pulled.windows.length ? { ...pulled, origin: { kind: 'server' } } : pulled;
        if (limits.windows.length && !limits.stale) await saveSnapshot(userId, provider, 'server', limits, 'pull');
        // a pull that came back empty (e.g. credentials not readable) → the pushed limits
        if (!limits.windows.length) return (await readingOf(userId, provider, await snapshotRows([userId], provider), undefined)) ?? limits;
        return limits;
      } catch (err) {
        // the CLI read failed (backoff, unreadable login): the last pushed/pulled limits, marked stale
        const snap = await readingOf(userId, provider, await snapshotRows([userId], provider), undefined);
        if (snap) return { ...snap, stale: true };
        throw providerError(err, 503);
      }
    },
    async recordLimits(userId, provider, pushed, from) {
      // the reading names its account and source; whatever a device put into it is replaced (untrusted)
      const { key, origin } = await accountOfRun(userId, provider, from?.runId);
      // windows the push did not carry are kept, but only from the same account (PLQ-619)
      const [prevRow] = (await snapshotRows([userId], provider)).filter((r) => r.accountKey === key);
      const byId = new Map((prevRow?.limits.windows ?? []).map((w) => [w.id, w]));
      for (const w of pushed.windows) byId.set(w.id, w);
      const merged: ProviderLimits = {
        provider,
        windows: [...byId.values()],
        fetchedAt: pushed.fetchedAt || new Date().toISOString(),
        stale: false,
        ...(origin ? { origin } : {}),
      };
      await saveSnapshot(userId, provider, key, merged, 'push');
      // the server-side plugin's cache matters only where the server reads its own login (D60 h2)
      if (legacy()) {
        const p = await plugin(provider).catch(() => null);
        try {
          p?.pushLimits?.(userContext(userId, provider), merged);
        } catch (err) {
          ctx.log.warn({ err, provider }, 'feeding pushed limits to the provider failed');
        }
      }
      await ctx.bus.emit('agent.provider.limits', { userId, provider, limits: merged }, { audience: { users: [userId] } });
    },
    async latestLimits(userIds, provider, scope) {
      const out = new Map<Id, ProviderLimits>();
      const rows = await snapshotRows(userIds, provider);
      for (const userId of new Set(userIds)) {
        const reading = await readingOf(userId, provider, rows, scope);
        if (reading) out.set(userId, reading);
      }
      return out;
    },
    async update(provider, actingUserId, orgId) {
      await ctx.plugins.scan();
      const versions = ctx.plugins
        .available(provider)
        .filter((v) => v.manifest.kind === 'provider')
        .map((v) => v.version)
        .sort(semver.rcompare);
      const latest = versions[0];
      if (!latest) throw notFound(sm('providerNotInstalled', { provider }));
      try {
        await ctx.plugins.activate(provider, latest);
      } catch (err) {
        ctx.log.error({ err, provider, latest }, 'activating provider version failed');
        throw new HttpError(500, 'provider_update_failed', sm('couldNotActivateVersion', { latest }));
      }
      // keep the marketplace installation record in sync when that module is present
      const marketplace = ctx.services.optional('marketplace');
      if (marketplace) {
        await marketplace.install({ orgId, kind: 'provider', slug: provider, version: latest, actingUserId }).catch((err: unknown) => ctx.log.warn({ err }, 'marketplace provider install failed'));
      }
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'provider.updated', target: `${provider}@${latest}`, data: {} });
      const updated = (await info()).find((p) => p.id === provider);
      return updated!;
    },
  };
}
