import { z } from 'zod';
import type { DashboardContributor, DashboardData, DashboardService, Id, ProviderLimits } from '@hive/contracts';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { badRequest, sm } from '../../sdk.ts';
import { aggregate } from './aggregate.ts';
import { registerInbox } from './inbox-routes.ts';
import { viewerLocale } from './locale.ts';

/** D86: core module, always on (home page, Inbox and the registry of module contributions) */
export const manifest = { id: 'dashboard', optional: false, requires: [] } satisfies ModuleManifestInput;

/**
 * Dashboard (PLAN §14): the start page: what needs the signed-in person's decision, counters,
 * their Claude limits (+ shortcut to "Team limits") and recent activity. Modules contribute
 * through the `dashboard` service (`register` in their onReady); this module only merges.
 *
 *   GET /api/dashboard?projectId=<id>
 *
 * v3: Inbox (preview feature) and the "Reminders" / "Agent cost" widgets; see
 * inbox-routes.ts.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const contributors = new Map<string, DashboardContributor>();
  const service: DashboardService = {
    register(c) {
      contributors.set(c.id, c);
    },
  };
  ctx.services.provide('dashboard', service);
  registerInbox(ctx, () => [...contributors.values()]);

  async function myLimits(userId: Id): Promise<ProviderLimits | null> {
    const providers = ctx.services.optional('providers');
    if (!providers) return null;
    const known = (await providers.latestLimits([userId], 'claude').catch(() => new Map<Id, ProviderLimits>())).get(userId);
    if (known && !known.stale) return known;
    // a fresh read is cached by the provider (~4 min); never let it hold the dashboard up
    const fresh = await Promise.race([providers.limits(userId, 'claude').catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 2500).unref())]);
    return fresh && fresh.windows.length ? fresh : (known ?? null);
  }

  ctx.app.get('/', { preHandler: ctx.auth.requireOrgRole('member') }, async (req): Promise<DashboardData> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const q = z.object({ projectId: z.string().uuid().optional() }).parse(req.query);
    if (q.projectId) {
      const p = await ctx.identity.getProject(q.projectId);
      if (!p || p.orgId !== org.id) throw badRequest(sm('unknownProject'));
    }
    const query = { orgId: org.id, userId: user.id, role: org.role, projectId: q.projectId ?? null, locale: await viewerLocale(ctx, req, user.id) };
    const [merged, limits, team] = await Promise.all([
      aggregate([...contributors.values()], query, (id, err) => ctx.log.warn({ err, contributor: id }, 'dashboard contributor failed')),
      myLimits(user.id).catch(() => null),
      (async () => {
        const t = ctx.services.optional('team');
        if (!t) return null;
        const res = await t.limits(org.id, user.id).catch(() => null);
        if (!res) return null;
        const others = res.members.filter((m) => !m.me);
        const best = others.map((m) => m.available).filter((x): x is number => typeof x === 'number');
        return { visible: others.length, available: best.length ? Math.max(...best) : null };
      })(),
    ]);
    return { ...merged, limits, teamLimits: team, generatedAt: new Date().toISOString() };
  });
}
