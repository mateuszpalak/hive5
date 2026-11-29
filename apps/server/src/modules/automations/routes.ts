import { z } from 'zod';
import { roleAtLeast, type Id, type JsonObject, type OrgRole } from '@hive/contracts';
import { forbidden, notFound, type ModuleContext } from '../../sdk.ts';
import { COMMON_VARIABLES, INTERNAL_EVENTS, WEBHOOK_EVENT_LABELS } from './catalog.ts';
import type { Integrations } from './integrations.ts';
import { toPollState, type PollersRepo, type PollManager } from './polling.ts';
import type { RunsRepo } from './repo.ts';
import { nextRuns, scheduleFromPreset, validateSchedule } from './schedule.ts';
import { automationInputSchema, automationPatchSchema, schedulePresetSchema } from './schemas.ts';
import type { AutomationsCore } from './service.ts';

const idParams = z.object({ id: z.string().uuid() });
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) });
const jsonObject = z.record(z.string(), z.json()) as unknown as z.ZodType<JsonObject>;

async function optionalList<T>(fn: (() => Promise<T[]>) | undefined): Promise<T[] | null> {
  if (!fn) return null;
  try {
    return await fn();
  } catch {
    return null;
  }
}

export function registerRoutes(ctx: ModuleContext, deps: { service: AutomationsCore; runs: RunsRepo; integrations: Integrations; polls?: PollManager; pollers?: PollersRepo }): void {
  const { app, auth } = ctx;
  const { service, runs, integrations, polls, pollers } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  /** trigger payloads and step outputs may contain data only the owner could see */
  const canSeeRuns = (automation: { ownerId: Id }, userId: Id, role: string) => automation.ownerId === userId || roleAtLeast(role as OrgRole, 'admin');
  const redact = <T extends { triggerPayload: JsonObject; output: JsonObject | null; steps: unknown[] }>(run: T): T => ({
    ...run,
    triggerPayload: {},
    output: null,
    steps: (run.steps as { output?: unknown }[]).map((st) => ({ ...st, output: null })),
  });

  async function loadInOrg(id: Id, orgId: Id) {
    const automation = await service.getAutomation(id);
    if (!automation || automation.orgId !== orgId) throw notFound('Nie znaleziono automatyzacji');
    return automation;
  }

  // ---- automations -----------------------------------------------------------------------------

  app.get('/', member, async (req) => {
    const org = auth.org(req);
    return { automations: await service.listAutomations(org.id) };
  });

  app.post('/', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const input = automationInputSchema.parse(req.body);
    const automation = await service.createAutomation(org.id, input, user.id);
    return reply.status(201).send({ automation });
  });

  /** Everything the editor needs for its pickers. Missing modules degrade to empty lists (null = unknown). */
  app.get('/options', member, async (req) => {
    const org = auth.org(req);
    const services = ctx.services;
    const agentsSvc = services.optional('agents');
    const workflowsSvc = services.optional('workflows');
    const chatSvc = services.optional('chat');
    const agents = await optionalList(agentsSvc ? () => agentsSvc.listAgents(org.id) : undefined);
    const workflows = await optionalList(workflowsSvc ? () => workflowsSvc.listDefinitions(org.id) : undefined);
    const channels = await optionalList(chatSvc ? () => chatSvc.listChannels(org.id) : undefined);
    const members = await ctx.identity.listMembers(org.id);
    const apps = integrations.availableApps().map((a) => ({
      slug: a.slug,
      name: a.manifest.name,
      icon: a.manifest.icon,
      events: [...new Set([...a.manifest.app.webhooks, ...Object.keys(WEBHOOK_EVENT_LABELS[a.slug] ?? {})])].map((event) => ({
        event,
        label: WEBHOOK_EVENT_LABELS[a.slug]?.[event]?.label ?? event,
        variables: WEBHOOK_EVENT_LABELS[a.slug]?.[event]?.variables ?? [],
      })),
    }));
    return {
      agents: agents?.map((a) => ({ id: a.id, name: a.name, slug: a.slug, avatar: a.avatar, role: a.role })) ?? null,
      workflows: workflows?.map((w) => ({ id: w.id, name: w.name, slug: w.slug ?? null, projectId: w.projectId ?? null })) ?? null,
      channels: channels?.filter((c) => c.kind !== 'dm' && c.kind !== 'group_dm').map((c) => ({ id: c.id, name: c.name })) ?? null,
      members: members.map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, avatarUrl: m.user.avatarUrl, role: m.role })),
      apps,
      events: INTERNAL_EVENTS,
      variables: COMMON_VARIABLES,
    };
  });

  /** Preview a schedule: next fire times or a validation error. */
  app.post('/schedule-preview', member, async (req) => {
    const body = z.object({ preset: schedulePresetSchema, cron: z.string().max(120).optional(), timezone: z.string().max(64).optional() }).parse(req.body);
    let trigger;
    try {
      trigger = scheduleFromPreset(body.preset, { ...(body.cron !== undefined ? { cron: body.cron } : {}), ...(body.timezone ? { timezone: body.timezone } : {}) });
    } catch (err) {
      return { cron: '', nextRuns: [], error: (err as Error).message };
    }
    const error = body.preset.type === 'cron' ? validateSchedule(trigger) : null;
    return { cron: trigger.cron, nextRuns: error ? [] : nextRuns(trigger, 3).map((d) => d.toISOString()), error };
  });

  app.get('/:id', member, async (req) => {
    const org = auth.org(req);
    const { id } = idParams.parse(req.params);
    const automation = await loadInOrg(id, org.id);
    const poll = automation.trigger.kind === 'poll' && pollers ? await pollers.forAutomation(id) : null;
    return { automation, poll: poll ? toPollState(poll) : null };
  });

  /** Poll trigger: poll right now ("Sprawdź teraz"). */
  app.post('/:id/poll', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParams.parse(req.params);
    const automation = await loadInOrg(id, org.id);
    await service.assertCanEdit(automation, user.id);
    const row = automation.trigger.kind === 'poll' && pollers ? await pollers.forAutomation(id) : null;
    if (!row || !polls) throw notFound('Ta automatyzacja nie odpytuje integracji');
    return polls.pollNow(row.id);
  });

  app.patch('/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParams.parse(req.params);
    await loadInOrg(id, org.id);
    const patch = automationPatchSchema.parse(req.body);
    return { automation: await service.update(id, patch, user.id) };
  });

  app.delete('/:id', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParams.parse(req.params);
    await loadInOrg(id, org.id);
    await service.remove(id, user.id);
    return reply.status(204).send();
  });

  app.post('/:id/run', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParams.parse(req.params);
    await loadInOrg(id, org.id);
    const body = z.object({ payload: jsonObject.optional() }).parse(req.body ?? {});
    const { runId } = await service.runNow(id, { actingUserId: user.id, ...(body.payload ? { payload: body.payload } : {}) });
    return reply.status(202).send({ runId });
  });

  app.get('/:id/runs', member, async (req) => {
    const org = auth.org(req);
    const { id } = idParams.parse(req.params);
    const automation = await loadInOrg(id, org.id);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.string().datetime().optional() }).parse(req.query);
    const list = await runs.list(id, { limit: q.limit, before: q.before });
    return { runs: canSeeRuns(automation, auth.user(req).id, org.role) ? list : list.map(redact) };
  });

  app.get('/runs/:runId', member, async (req) => {
    const org = auth.org(req);
    const { runId } = z.object({ runId: z.string().uuid() }).parse(req.params);
    const run = await runs.get(runId);
    if (!run || run.orgId !== org.id) throw notFound('Nie znaleziono przebiegu');
    const automation = await service.getAutomation(run.automationId);
    if (!automation || !canSeeRuns(automation, auth.user(req).id, org.role)) throw notFound('Nie znaleziono przebiegu');
    return { run };
  });

  // ---- integrations (GitHub, Sentry …) ----------------------------------------------------------

  app.get('/integrations', member, async (req) => {
    const org = auth.org(req);
    const list = await integrations.list(org.id);
    // members see status only; settings/webhook URLs are for admins
    if (org.role === 'member') return { integrations: list.map((i) => ({ ...i, settings: {}, webhookUrl: '' })) };
    return { integrations: list };
  });

  app.get('/integrations/:slug', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = slugParams.parse(req.params);
    if (!integrations.availableApps().some((a) => a.slug === slug)) throw notFound('Nieznana integracja');
    return { integration: await integrations.summary(org.id, slug) };
  });

  app.put('/integrations/:slug', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = slugParams.parse(req.params);
    const body = z.object({ enabled: z.boolean().optional(), settings: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
    return { integration: await integrations.save(org.id, slug, body, user.id) };
  });

  app.delete('/integrations/:slug', admin, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = slugParams.parse(req.params);
    await integrations.remove(org.id, slug, user.id);
    return reply.status(204).send();
  });

  /** Integration-wide polling (no public webhook URL needed): enable + interval. */
  app.put('/integrations/:slug/polling', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = slugParams.parse(req.params);
    const body = z
      .object({
        enabled: z.boolean(),
        intervalSeconds: z
          .number()
          .int()
          .min(60)
          .max(7 * 24 * 3600)
          .optional(),
      })
      .parse(req.body);
    return { integration: await integrations.setPolling(org.id, slug, body, user.id) };
  });

  app.post('/integrations/:slug/poll', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = slugParams.parse(req.params);
    if (!pollers || !polls) throw notFound('Odpytywanie jest niedostępne');
    const rows = (await pollers.listForIntegration(org.id, slug)).filter((r) => r.enabled);
    if (rows.length === 0) throw notFound('Odpytywanie tej integracji jest wyłączone');
    const results = [];
    for (const row of rows) results.push(await polls.pollNow(row.id));
    return { results, integration: await integrations.summary(org.id, slug) };
  });

  app.post('/integrations/:slug/test', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = slugParams.parse(req.params);
    const body = z.object({ settings: z.record(z.string(), z.unknown()).optional() }).parse(req.body ?? {});
    if (org.role === 'member') throw forbidden();
    return integrations.test(org.id, slug, body.settings);
  });
}
