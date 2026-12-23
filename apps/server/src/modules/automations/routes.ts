import { z } from 'zod';
import { jsonObjectSchema, roleAtLeast, type AppsService, type AutomationRunRecord, type ChannelSummary, type ChatService, type Id, type OrgRole, errorMessage } from '@hive/contracts';
import { forbidden, notFound, type ModuleContext, sm, parseRequest } from '../../sdk.ts';
import { COMMON_VARIABLES, INTERNAL_EVENTS, WEBHOOK_EVENT_LABELS } from './catalog.ts';
import { isAvailableApp, type IntegrationCatalog } from './integrations.ts';
import { toPollState, type PollersRepo, type PollManager } from './polling.ts';
import type { RunsRepo } from './repo.ts';
import { nextRuns, scheduleFromPreset, validateSchedule } from './schedule.ts';
import { automationInputSchema, automationPatchSchema, schedulePresetSchema } from './schemas.ts';
import type { AutomationsCore } from './service.ts';

const idParams = z.object({ id: z.string().uuid() });
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) });
const jsonObject = jsonObjectSchema;

async function optionalList<T>(fn: (() => Promise<T[]>) | undefined): Promise<T[] | null> {
  if (!fn) return null;
  try {
    return await fn();
  } catch {
    return null;
  }
}

function appOptions(apps: AppsService) {
  return apps.availableApps().map((a) => ({
    slug: a.slug,
    name: a.name,
    icon: a.icon,
    events: [...new Set([...a.webhooks, ...Object.keys(WEBHOOK_EVENT_LABELS[a.slug] ?? {})])].map((event) => ({
      event,
      label: WEBHOOK_EVENT_LABELS[a.slug]?.[event]?.label ?? event,
      variables: WEBHOOK_EVENT_LABELS[a.slug]?.[event]?.variables ?? [],
    })),
  }));
}

interface RouteDeps {
  service: AutomationsCore;
  runs: RunsRepo;
  apps: () => AppsService;
  integrations: IntegrationCatalog;
  polls?: PollManager;
  pollers?: PollersRepo;
}

const pollingSettingsBodySchema = z.object({
  enabled: z.boolean(),
  intervalSeconds: z
    .number()
    .int()
    .min(60)
    .max(7 * 24 * 3600)
    .optional(),
});

async function readableChannels(chat: ChatService, orgId: Id, userId: Id): Promise<ChannelSummary[]> {
  const all = await chat.listChannels(orgId);
  const readable = await Promise.all(all.map((c) => c.kind === 'public' || chat.canRead(userId, c.id)));
  return all.filter((_, i) => readable[i]);
}

export function registerRoutes(ctx: ModuleContext, deps: RouteDeps): void {
  const { app, auth } = ctx;
  const { service, runs, apps, integrations, polls, pollers } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  const canSeeRuns = (automation: { ownerId: Id }, userId: Id, role: string) => automation.ownerId === userId || roleAtLeast(role as OrgRole, 'admin');
  const redact = (run: AutomationRunRecord): AutomationRunRecord => ({
    ...run,
    triggerPayload: {},
    output: null,
    steps: run.steps.map((st) => ({ ...st, output: null })),
  });

  async function loadInOrg(id: Id, orgId: Id) {
    const automation = await service.getAutomation(id);
    if (!automation || automation.orgId !== orgId) throw notFound(sm('automationNotFound'));
    return automation;
  }

  app.get('/', member, async (req) => {
    const org = auth.org(req);
    return { automations: await service.listAutomations(org.id) };
  });

  app.post('/', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const input = parseRequest(automationInputSchema, req.body);
    const automation = await service.createAutomation(org.id, input, user.id);
    return reply.status(201).send({ automation });
  });

  app.get('/options', member, async (req) => {
    const org = auth.org(req);
    const services = ctx.services;
    const agentsSvc = services.optional('agents');
    const workflowsSvc = services.optional('workflows');
    const workflowsOff = Boolean((await services.optional('modules')?.offIds(org.id))?.includes('workflows'));
    const chatSvc = services.optional('chat');
    const agents = await optionalList(agentsSvc ? () => agentsSvc.listAgents(org.id) : undefined);
    const workflows = workflowsOff ? [] : await optionalList(workflowsSvc ? () => workflowsSvc.listDefinitions(org.id) : undefined);
    const channels = await optionalList(chatSvc ? () => readableChannels(chatSvc, org.id, auth.user(req).id) : undefined);
    const members = await ctx.identity.listMembers(org.id);
    return {
      agents: agents?.map((a) => ({ id: a.id, name: a.name, slug: a.slug, avatar: a.avatar, role: a.role })) ?? null,
      workflows: workflows?.map((w) => ({ id: w.id, name: w.name, slug: w.slug ?? null, projectId: w.projectId ?? null, needsTask: w.needsTask })) ?? null,
      channels: channels?.filter((c) => c.kind !== 'dm' && c.kind !== 'group_dm').map((c) => ({ id: c.id, name: c.name })) ?? null,
      members: members.map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, avatarUrl: m.user.avatarUrl, role: m.role })),
      apps: appOptions(apps()),
      events: INTERNAL_EVENTS,
      variables: COMMON_VARIABLES,
    };
  });

  app.post('/schedule-preview', member, async (req) => {
    const body = parseRequest(z.object({ preset: schedulePresetSchema, cron: z.string().max(120).optional(), timezone: z.string().max(64).optional() }), req.body);
    let trigger;
    try {
      trigger = scheduleFromPreset(body.preset, { ...(body.cron !== undefined ? { cron: body.cron } : {}), ...(body.timezone ? { timezone: body.timezone } : {}) });
    } catch (err) {
      return { cron: '', nextRuns: [], error: errorMessage(err) };
    }
    const error = body.preset.type === 'cron' ? validateSchedule(trigger) : null;
    return { cron: trigger.cron, nextRuns: error ? [] : nextRuns(trigger, 3).map((d) => d.toISOString()), error };
  });

  app.get('/:id', member, async (req) => {
    const org = auth.org(req);
    const { id } = parseRequest(idParams, req.params);
    const automation = await loadInOrg(id, org.id);
    const poll = automation.trigger.kind === 'poll' && pollers ? await pollers.forAutomation(id) : null;
    return { automation, poll: poll ? toPollState(poll) : null };
  });

  app.post('/:id/poll', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const automation = await loadInOrg(id, org.id);
    await service.assertCanEdit(automation, user.id);
    const row = automation.trigger.kind === 'poll' && pollers ? await pollers.forAutomation(id) : null;
    if (!row || !polls) throw notFound(sm('automationDoesNotPollIntegration'));
    return polls.pollNow(row.id);
  });

  app.patch('/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    await loadInOrg(id, org.id);
    const patch = parseRequest(automationPatchSchema, req.body);
    return { automation: await service.update(id, patch, user.id) };
  });

  app.delete('/:id', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    await loadInOrg(id, org.id);
    await service.remove(id, user.id);
    return reply.status(204).send();
  });

  app.post('/:id/run', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    await loadInOrg(id, org.id);
    const body = parseRequest(z.object({ payload: jsonObject.optional() }), req.body ?? {});
    const { runId } = await service.runNow(id, { actingUserId: user.id, ...(body.payload ? { payload: body.payload } : {}) });
    return reply.status(202).send({ runId });
  });

  app.get('/:id/runs', member, async (req) => {
    const org = auth.org(req);
    const { id } = parseRequest(idParams, req.params);
    const automation = await loadInOrg(id, org.id);
    const q = parseRequest(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.string().datetime().optional() }), req.query);
    const list = await runs.list(id, { limit: q.limit, before: q.before });
    return { runs: canSeeRuns(automation, auth.user(req).id, org.role) ? list : list.map(redact) };
  });

  app.get('/runs/:runId', member, async (req) => {
    const org = auth.org(req);
    const { runId } = parseRequest(z.object({ runId: z.string().uuid() }), req.params);
    const run = await runs.get(runId);
    if (!run || run.orgId !== org.id) throw notFound(sm('runNotFound'));
    const automation = await service.getAutomation(run.automationId);
    if (!automation || !canSeeRuns(automation, auth.user(req).id, org.role)) throw notFound(sm('runNotFound'));
    return { run };
  });

  app.get('/integrations', member, async (req) => {
    const org = auth.org(req);
    const list = await integrations.list(org.id);
    if (org.role === 'member') return { integrations: list.map((i) => ({ ...i, settings: {}, webhookUrl: '' })) };
    return { integrations: list };
  });

  app.get('/integrations/:slug', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = parseRequest(slugParams, req.params);
    if (!isAvailableApp(apps(), slug)) throw notFound(sm('unknownIntegration'));
    return { integration: await integrations.summary(org.id, slug) };
  });

  app.put('/integrations/:slug', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = parseRequest(slugParams, req.params);
    const body = parseRequest(z.object({ enabled: z.boolean().optional(), settings: z.record(z.string(), z.unknown()).optional() }), req.body);
    return { integration: await integrations.withDelivery(org.id, await apps().save(org.id, slug, body, user.id)) };
  });

  app.delete('/integrations/:slug', admin, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = parseRequest(slugParams, req.params);
    await apps().remove(org.id, slug, user.id);
    return reply.status(204).send();
  });

  app.put('/integrations/:slug/polling', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { slug } = parseRequest(slugParams, req.params);
    const body = parseRequest(pollingSettingsBodySchema, req.body);
    return { integration: await integrations.setPolling(org.id, slug, body, user.id) };
  });

  app.post('/integrations/:slug/poll', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = parseRequest(slugParams, req.params);
    if (!pollers || !polls) throw notFound(sm('pollingUnavailable'));
    const rows = (await pollers.listForIntegration(org.id, slug)).filter((r) => r.enabled);
    if (rows.length === 0) throw notFound(sm('pollingIntegrationTurnedOff'));
    const results = [];
    for (const row of rows) results.push(await polls.pollNow(row.id));
    return { results, integration: await integrations.summary(org.id, slug) };
  });

  app.post('/integrations/:slug/test', admin, async (req) => {
    const org = auth.org(req);
    const { slug } = parseRequest(slugParams, req.params);
    const body = parseRequest(z.object({ settings: z.record(z.string(), z.unknown()).optional() }), req.body ?? {});
    if (org.role === 'member') throw forbidden();
    return apps().test(org.id, slug, body.settings);
  });
}
