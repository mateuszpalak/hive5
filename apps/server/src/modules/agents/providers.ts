import { join } from 'node:path';
import semver from 'semver';
import type { Id, ProviderAccountStatus, ProviderLimits, ProvidersService } from '@hive/contracts';
import type { ProviderManifest, ProviderPlugin, ProviderUserContext } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError, notFound } from '../../sdk.ts';
import { SLUG_RE, type ProviderInfo } from './types.ts';

/** Providers announced in the UI before their plugin exists (PLAN §5: Codex in the next iteration). */
export const COMING_SOON_PROVIDERS: ProviderInfo[] = [
  {
    id: 'codex',
    name: 'Codex',
    description: 'Agenci na koncie ChatGPT/OpenAI (Codex CLI). Dostępne w kolejnej wersji.',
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
  /** activate the newest available plugin version (hot swap) */
  update(provider: string, actingUserId: Id, orgId: Id): Promise<ProviderInfo>;
  userContext(userId: Id, provider: string, signal?: AbortSignal): ProviderUserContext;
  plugin(provider: string): Promise<ProviderPlugin>;
}

/** Errors thrown by provider plugins carry Polish, user-facing messages. */
export function providerError(err: unknown, status = 400): HttpError {
  if (err instanceof HttpError) return err;
  const e = err as { name?: string; message?: string; code?: string };
  if (e?.name === 'LimitsUnavailableError') return new HttpError(503, 'limits_unavailable', e.message ?? 'Limity są chwilowo niedostępne');
  if (e?.name === 'ClaudeCliMissingError') return new HttpError(503, 'provider_cli_missing', e.message ?? 'Brak CLI providera');
  return new HttpError(status, e?.code ? `provider_${e.code}` : 'provider_error', e?.message || 'Błąd providera');
}

export function createProvidersService(ctx: ModuleContext): ProvidersServiceImpl {
  const isKnownSoon = (id: string) => COMING_SOON_PROVIDERS.some((p) => p.id === id) && ctx.plugins.available(id).length === 0;

  async function plugin(provider: string): Promise<ProviderPlugin> {
    if (!SLUG_RE.test(provider)) throw notFound('Nieznany provider');
    if (isKnownSoon(provider)) throw new HttpError(400, 'provider_coming_soon', 'Ten provider będzie dostępny wkrótce');
    if (ctx.plugins.available(provider).length === 0) await ctx.plugins.scan();
    const versions = ctx.plugins.available(provider);
    if (versions.length === 0 || versions[0]!.manifest.kind !== 'provider') throw notFound(`Provider „${provider}” nie jest zainstalowany`);
    try {
      return await ctx.plugins.getProvider(provider);
    } catch (err) {
      ctx.log.error({ err, provider }, 'loading provider plugin failed');
      throw new HttpError(503, 'provider_unavailable', `Nie udało się załadować pluginu „${provider}”`);
    }
  }

  function configDir(userId: Id, provider: string): string {
    if (!UUID_RE.test(userId) || !SLUG_RE.test(provider)) throw new Error('Niepoprawny użytkownik lub provider');
    return join(ctx.config.dataDir, 'users', userId, provider);
  }

  function userContext(userId: Id, provider: string, signal?: AbortSignal): ProviderUserContext {
    return { userId, configDir: configDir(userId, provider), log: ctx.log.child({ provider, userId }), ...(signal ? { signal } : {}) };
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
      });
    }
    out.sort((a, b) => (a.id === 'claude' ? -1 : b.id === 'claude' ? 1 : a.name.localeCompare(b.name)));
    for (const soon of COMING_SOON_PROVIDERS) if (!bySlug.has(soon.id)) out.push(soon);
    return out;
  }

  return {
    async list() {
      return (await info()).map((p) => ({ id: p.id, name: p.name, version: p.version, available: p.available }));
    },
    info,
    plugin,
    userContext,
    configDir,
    async status(userId, provider) {
      if (isKnownSoon(provider)) return { provider, connected: false, error: 'Wkrótce', checkedAt: new Date().toISOString() };
      const p = await plugin(provider);
      try {
        return await p.status(userContext(userId, provider));
      } catch (err) {
        throw providerError(err, 500);
      }
    },
    async startLogin(userId, provider) {
      const p = await plugin(provider);
      try {
        return await p.login.start(userContext(userId, provider));
      } catch (err) {
        throw providerError(err);
      }
    },
    async completeLogin(userId, provider, input) {
      const p = await plugin(provider);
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
      const p = await plugin(provider);
      try {
        await p.logout(userContext(userId, provider));
      } catch (err) {
        throw providerError(err);
      }
      await notifyChanged(userId, provider, { provider, connected: false, checkedAt: new Date().toISOString() });
    },
    async limits(userId, provider, options): Promise<ProviderLimits> {
      const p = await plugin(provider);
      try {
        return await p.limits(userContext(userId, provider), options);
      } catch (err) {
        throw providerError(err, 503);
      }
    },
    async update(provider, actingUserId, orgId) {
      await ctx.plugins.scan();
      const versions = ctx.plugins
        .available(provider)
        .filter((v) => v.manifest.kind === 'provider')
        .map((v) => v.version)
        .sort(semver.rcompare);
      const latest = versions[0];
      if (!latest) throw notFound(`Provider „${provider}” nie jest zainstalowany`);
      try {
        await ctx.plugins.activate(provider, latest);
      } catch (err) {
        ctx.log.error({ err, provider, latest }, 'activating provider version failed');
        throw new HttpError(500, 'provider_update_failed', `Nie udało się aktywować wersji ${latest}`);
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
