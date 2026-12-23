import { z } from 'zod';
import { canConfigureInstallation, canManageInstallation, CREDENTIAL_SETTINGS_KINDS, isPermanentItem, roleAtLeast, type Json, type MarketplaceActor } from '@hive/contracts';
import { semverSchema, slugSchema } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, sm, parseRequest } from '../../sdk.ts';
import { CATALOG_KINDS, ORG_ITEM_KINDS, type CatalogKind } from './kinds.ts';
import type { OrgItems } from './org-items.ts';
import type { TemplateChannels } from './template-channels.ts';
import type { MarketplaceServiceImpl } from './service.ts';
import type { InstallationView } from './types.ts';

const kindSchema = z.enum(CATALOG_KINDS);
const itemParams = z.object({ kind: kindSchema, slug: slugSchema });
const orgKindSchema = z.enum(ORG_ITEM_KINDS);

function installationGuards(service: MarketplaceServiceImpl) {
  async function installerOf(orgId: string, kind: CatalogKind, slug: string): Promise<{ kind: CatalogKind; slug: string; installedBy: string | null }> {
    const found = await service.installer({ orgId, kind, slug });
    if (!found) throw notFound(sm('itemNotInstalled', { slug }));
    return { kind, slug, installedBy: found.installedBy };
  }
  async function assertCanManage(who: MarketplaceActor, orgId: string, kind: CatalogKind, slug: string) {
    if (isPermanentItem({ kind, slug })) throw conflict(sm('permanentItemStays'));
    if (!canManageInstallation(who, await installerOf(orgId, kind, slug))) throw forbidden(sm(kind === 'guideline' ? 'onlyAdminManageGuidelines' : 'onlyInstallerOrAdminManageInstallation'));
  }
  async function assertCanConfigure(who: MarketplaceActor, orgId: string, kind: CatalogKind, slug: string) {
    const installation = await installerOf(orgId, kind, slug);
    if (canConfigureInstallation(who, installation)) return;
    throw forbidden(CREDENTIAL_SETTINGS_KINDS.includes(kind) ? sm('onlyAdminAppSettings') : sm('onlyInstallerOrAdminSettings'));
  }
  return { assertCanManage, assertCanConfigure };
}

export function registerRoutes(ctx: ModuleContext, service: MarketplaceServiceImpl, orgItems: OrgItems, templates: TemplateChannels): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const actor = (req: Parameters<typeof auth.user>[0]) => {
    const user = auth.user(req);
    const org = auth.org(req);
    return { id: user.id, name: user.name, role: org.role };
  };

  const { assertCanManage, assertCanConfigure } = installationGuards(service);

  app.get('/items', member, async (req) => {
    const q = parseRequest(z.object({ kind: kindSchema.optional(), q: z.string().max(200).optional() }), req.query);
    const items = await service.listAll({ orgId: auth.org(req).id, ...(q.kind ? { kind: q.kind } : {}), ...(q.q ? { query: q.q } : {}) });
    return { items };
  });

  app.get('/items/:kind/:slug', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const { version } = parseRequest(z.object({ version: semverSchema.optional() }), req.query);
    const item = await service.getItem({ orgId: auth.org(req).id, kind, slug, ...(version ? { version } : {}) });
    if (!item) throw notFound(sm('marketplaceItemNotFound'));
    return { item };
  });

  app.get('/items/:kind/:slug/plan', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const { version } = parseRequest(z.object({ version: semverSchema.optional() }), req.query);
    return { steps: await service.planInstall({ orgId: auth.org(req).id, kind, slug, ...(version ? { version } : {}) }) };
  });

  app.get('/catalog/status', admin, async () => {
    const c = await service.catalog();
    return { loadedAt: c.loadedAt, items: c.index.latestAll().length, errors: c.errors };
  });

  app.post('/catalog/reload', admin, async () => service.reloadCatalog());

  app.get('/installations', member, async (req) => {
    const { kind } = parseRequest(z.object({ kind: kindSchema.optional() }), req.query);
    return { installations: await service.listInstalled({ orgId: auth.org(req).id, ...(kind ? { kind } : {}) }) };
  });

  app.get('/updates', member, async (req) => ({ updates: await service.listUpdates({ orgId: auth.org(req).id }) }));

  app.post('/installations', member, async (req, reply) => {
    const body = parseRequest(z.object({ kind: kindSchema, slug: slugSchema, version: semverSchema.optional() }), req.body);
    const result = await service.installWithPlan({ orgId: auth.org(req).id, actingUserId: auth.user(req).id, actor: actor(req), ...body });
    reply.code(201);
    return result;
  });

  app.post('/installations/:kind/:slug/update', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const { version } = parseRequest(z.object({ version: semverSchema.optional() }), req.body ?? {});
    return service.update({ orgId: auth.org(req).id, kind, slug, actingUserId: auth.user(req).id, actor: actor(req), ...(version ? { version } : {}) });
  });

  app.patch('/installations/:kind/:slug', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const body = parseRequest(z.object({ enabled: z.boolean().optional(), settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional() }), req.body);
    const orgId = auth.org(req).id;
    const actingUserId = auth.user(req).id;
    const who = actor(req);
    if (body.enabled === undefined && !body.settings) throw badRequest(sm('nothingChange'));
    if (body.settings) await assertCanConfigure(who, orgId, kind, slug);
    if (body.enabled !== undefined) await assertCanManage(who, orgId, kind, slug);
    const readerId = roleAtLeast(who.role, 'admin') ? {} : { readerId: who.id };
    let installation = body.settings ? await service.updateSettings({ orgId, kind, slug, patch: body.settings as Record<string, Json>, actingUserId, ...readerId }) : null;
    if (body.enabled !== undefined) installation = await service.setEnabled({ orgId, kind, slug, enabled: body.enabled, actingUserId });
    return { installation };
  });

  app.get('/installations/:kind/:slug/settings', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const orgId = auth.org(req).id;
    await assertCanConfigure(actor(req), orgId, kind, slug);
    const item = await service.getInstalledItem({ orgId, kind, slug });
    if (!item) throw notFound(sm('itemNotInstalled', { slug }));
    const fields = await service.settingsFields({ orgId, kind, slug });
    const installation = item.installation as InstallationView;
    return { fields, settings: installation.settings, secretsSet: installation.secretsSet, webhookUrl: `${ctx.config.baseUrl}/api/plugins/${slug}/webhook?org=${orgId}` };
  });

  app.post('/installations/app/:slug/test', admin, async (req) => {
    const { slug } = parseRequest(z.object({ slug: slugSchema }), req.params);
    return { result: await service.testConnection({ orgId: auth.org(req).id, slug }) };
  });

  app.delete('/installations/:kind/:slug', member, async (req) => {
    const { kind, slug } = parseRequest(itemParams, req.params);
    const { force } = parseRequest(z.object({ force: z.enum(['1', 'true', '0', 'false']).optional() }), req.query);
    return service.uninstallDetailed({ orgId: auth.org(req).id, kind, slug, actingUserId: auth.user(req).id, actor: actor(req), force: force === '1' || force === 'true' });
  });

  app.get('/org-items', member, async (req) => {
    const { kind } = parseRequest(z.object({ kind: orgKindSchema.optional() }), req.query);
    return { items: await orgItems.list(auth.org(req).id, kind) };
  });

  app.post('/org-items', member, async (req, reply) => {
    const item = await orgItems.create(auth.org(req).id, actor(req), req.body);
    reply.code(201);
    return { item };
  });

  app.get('/org-items/:id', member, async (req) => {
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    return { item: await orgItems.get(auth.org(req).id, id) };
  });

  app.patch('/org-items/:id', member, async (req) => {
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    return { item: await orgItems.update(auth.org(req).id, actor(req), id, req.body) };
  });

  app.post('/org-items/:id/publish', member, async (req) => {
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    const { notes } = parseRequest(z.object({ notes: z.string().max(4000).default('') }), req.body ?? {});
    return { item: await orgItems.publish(auth.org(req).id, actor(req), id, notes) };
  });

  app.delete('/org-items/:id', member, async (req, reply) => {
    const { id } = parseRequest(z.object({ id: z.string().uuid() }), req.params);
    await orgItems.deleteDraft(auth.org(req).id, actor(req), id);
    return reply.code(204).send();
  });

  app.post('/org-items/:kind/:slug/versions', member, async (req, reply) => {
    const { kind, slug } = parseRequest(z.object({ kind: orgKindSchema, slug: slugSchema }), req.params);
    const { bump } = parseRequest(z.object({ bump: z.enum(['patch', 'minor', 'major']).default('patch') }), req.body ?? {});
    const item = await orgItems.newVersion(auth.org(req).id, actor(req), kind, slug, bump);
    reply.code(201);
    return { item };
  });

  app.delete('/org-items/:kind/:slug', member, async (req, reply) => {
    const { kind, slug } = parseRequest(z.object({ kind: orgKindSchema, slug: slugSchema }), req.params);
    await orgItems.deleteItem(auth.org(req).id, actor(req), kind, slug);
    return reply.code(204).send();
  });

  app.get('/channel-templates', member, async (req) => ({ templates: await templates.list(auth.org(req).id) }));

  app.get('/channel-templates/:slug', member, async (req) => {
    const { slug } = parseRequest(z.object({ slug: slugSchema }), req.params);
    const template = await templates.get(auth.org(req).id, slug);
    if (!template) throw notFound(sm('channelTemplateNotFound'));
    return { template };
  });

  app.post('/channel-templates/preview', member, async (req) => ({ preview: await templates.preview(auth.org(req).id, auth.user(req), req.body) }));

  app.post('/channels/from-template', member, async (req, reply) => {
    const result = await templates.create(auth.org(req).id, actor(req), req.body);
    reply.code(201);
    return result;
  });

  app.get('/channels/:channelId/pins', member, async (req) => {
    const { channelId } = parseRequest(z.object({ channelId: z.string().uuid() }), req.params);
    return templates.pins(auth.user(req).id, auth.org(req).id, channelId);
  });

  app.delete('/channels/:channelId/pins/:pinId', member, async (req) => {
    const { channelId, pinId } = parseRequest(z.object({ channelId: z.string().uuid(), pinId: z.string().uuid() }), req.params);
    return { pins: await templates.unpin(auth.user(req).id, auth.org(req).id, channelId, pinId) };
  });
}
