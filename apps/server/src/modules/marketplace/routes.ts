import { z } from 'zod';
import { canConfigureInstallation, canManageInstallation, CREDENTIAL_SETTINGS_KINDS, roleAtLeast, type Json, type MarketplaceActor } from '@hive/contracts';
import { semverSchema, slugSchema } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import { CATALOG_KINDS, ORG_ITEM_KINDS, type CatalogKind } from './kinds.ts';
import type { OrgItems } from './org-items.ts';
import type { TemplateChannels } from './template-channels.ts';
import type { MarketplaceServiceImpl } from './service.ts';
import type { InstallationView } from './types.ts';

const kindSchema = z.enum(CATALOG_KINDS);
const itemParams = z.object({ kind: kindSchema, slug: slugSchema });
const orgKindSchema = z.enum(ORG_ITEM_KINDS);

export function registerRoutes(ctx: ModuleContext, service: MarketplaceServiceImpl, orgItems: OrgItems, templates: TemplateChannels): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const actor = (req: Parameters<typeof auth.user>[0]) => {
    const user = auth.user(req);
    const org = auth.org(req);
    return { id: user.id, name: user.name, role: org.role };
  };

  // D74: members install, update and create; the installer or an admin manages an installation;
  // app / provider settings (org credentials) stay admin only. Rules: @hive/contracts marketplace-permissions.
  async function installerOf(orgId: string, kind: CatalogKind, slug: string): Promise<{ kind: CatalogKind; installedBy: string | null }> {
    const found = await service.installer({ orgId, kind, slug });
    if (!found) throw notFound(sm('itemNotInstalled', { slug }));
    return { kind, installedBy: found.installedBy };
  }
  async function assertCanManage(who: MarketplaceActor, orgId: string, kind: CatalogKind, slug: string) {
    if (!canManageInstallation(who, await installerOf(orgId, kind, slug))) throw forbidden(sm('onlyInstallerOrAdminManageInstallation'));
  }
  async function assertCanConfigure(who: MarketplaceActor, orgId: string, kind: CatalogKind, slug: string) {
    const installation = await installerOf(orgId, kind, slug);
    if (canConfigureInstallation(who, installation)) return;
    throw forbidden(CREDENTIAL_SETTINGS_KINDS.includes(kind) ? sm('onlyAdminAppSettings') : sm('onlyInstallerOrAdminSettings'));
  }

  // ---- catalog ---------------------------------------------------------------------------------

  app.get('/items', member, async (req) => {
    const q = z.object({ kind: kindSchema.optional(), q: z.string().max(200).optional() }).parse(req.query);
    const items = await service.listAll({ orgId: auth.org(req).id, ...(q.kind ? { kind: q.kind } : {}), ...(q.q ? { query: q.q } : {}) });
    return { items };
  });

  app.get('/items/:kind/:slug', member, async (req) => {
    const { kind, slug } = itemParams.parse(req.params);
    const { version } = z.object({ version: semverSchema.optional() }).parse(req.query);
    const item = await service.getItem({ orgId: auth.org(req).id, kind, slug, ...(version ? { version } : {}) });
    if (!item) throw notFound(sm('marketplaceItemNotFound'));
    return { item };
  });

  app.get('/items/:kind/:slug/plan', member, async (req) => {
    const { kind, slug } = itemParams.parse(req.params);
    const { version } = z.object({ version: semverSchema.optional() }).parse(req.query);
    return { steps: await service.planInstall({ orgId: auth.org(req).id, kind, slug, ...(version ? { version } : {}) }) };
  });

  app.get('/catalog/status', admin, async () => {
    const c = await service.catalog();
    return { loadedAt: c.loadedAt, items: c.index.latestAll().length, errors: c.errors };
  });

  app.post('/catalog/reload', admin, async () => service.reloadCatalog());

  // ---- installations ---------------------------------------------------------------------------

  app.get('/installations', member, async (req) => {
    const { kind } = z.object({ kind: kindSchema.optional() }).parse(req.query);
    return { installations: await service.listInstalled({ orgId: auth.org(req).id, ...(kind ? { kind } : {}) }) };
  });

  app.get('/updates', member, async (req) => ({ updates: await service.listUpdates({ orgId: auth.org(req).id }) }));

  app.post('/installations', member, async (req, reply) => {
    const body = z.object({ kind: kindSchema, slug: slugSchema, version: semverSchema.optional() }).parse(req.body);
    const result = await service.installWithPlan({ orgId: auth.org(req).id, actingUserId: auth.user(req).id, actor: actor(req), ...body });
    reply.code(201);
    return result;
  });

  app.post('/installations/:kind/:slug/update', member, async (req) => {
    const { kind, slug } = itemParams.parse(req.params);
    const { version } = z.object({ version: semverSchema.optional() }).parse(req.body ?? {});
    return service.update({ orgId: auth.org(req).id, kind, slug, actingUserId: auth.user(req).id, actor: actor(req), ...(version ? { version } : {}) });
  });

  app.patch('/installations/:kind/:slug', member, async (req) => {
    const { kind, slug } = itemParams.parse(req.params);
    const body = z.object({ enabled: z.boolean().optional(), settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional() }).parse(req.body);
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
    const { kind, slug } = itemParams.parse(req.params);
    const orgId = auth.org(req).id;
    await assertCanConfigure(actor(req), orgId, kind, slug);
    const item = await service.getInstalledItem({ orgId, kind, slug });
    if (!item) throw notFound(sm('itemNotInstalled', { slug }));
    const fields = await service.settingsFields({ orgId, kind, slug });
    const installation = item.installation as InstallationView; // secrets already stripped
    return { fields, settings: installation.settings, secretsSet: installation.secretsSet, webhookUrl: `${ctx.config.baseUrl}/api/plugins/${slug}/webhook?org=${orgId}` };
  });

  app.post('/installations/app/:slug/test', admin, async (req) => {
    const { slug } = z.object({ slug: slugSchema }).parse(req.params);
    return { result: await service.testConnection({ orgId: auth.org(req).id, slug }) };
  });

  app.delete('/installations/:kind/:slug', member, async (req) => {
    const { kind, slug } = itemParams.parse(req.params);
    const { force } = z.object({ force: z.enum(['1', 'true', '0', 'false']).optional() }).parse(req.query);
    return service.uninstallDetailed({ orgId: auth.org(req).id, kind, slug, actingUserId: auth.user(req).id, actor: actor(req), force: force === '1' || force === 'true' });
  });

  // ---- org items (create your own) ---------------------------------------------------------------

  app.get('/org-items', member, async (req) => {
    const { kind } = z.object({ kind: orgKindSchema.optional() }).parse(req.query);
    return { items: await orgItems.list(auth.org(req).id, kind) };
  });

  app.post('/org-items', member, async (req, reply) => {
    const item = await orgItems.create(auth.org(req).id, actor(req), req.body);
    reply.code(201);
    return { item };
  });

  app.get('/org-items/:id', member, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return { item: await orgItems.get(auth.org(req).id, id) };
  });

  app.patch('/org-items/:id', member, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return { item: await orgItems.update(auth.org(req).id, actor(req), id, req.body) };
  });

  app.post('/org-items/:id/publish', member, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { notes } = z.object({ notes: z.string().max(4000).default('') }).parse(req.body ?? {});
    return { item: await orgItems.publish(auth.org(req).id, actor(req), id, notes) };
  });

  app.delete('/org-items/:id', member, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await orgItems.deleteDraft(auth.org(req).id, actor(req), id);
    return reply.code(204).send();
  });

  app.post('/org-items/:kind/:slug/versions', member, async (req, reply) => {
    const { kind, slug } = z.object({ kind: orgKindSchema, slug: slugSchema }).parse(req.params);
    const { bump } = z.object({ bump: z.enum(['patch', 'minor', 'major']).default('patch') }).parse(req.body ?? {});
    const item = await orgItems.newVersion(auth.org(req).id, actor(req), kind, slug, bump);
    reply.code(201);
    return { item };
  });

  app.delete('/org-items/:kind/:slug', member, async (req, reply) => {
    const { kind, slug } = z.object({ kind: orgKindSchema, slug: slugSchema }).parse(req.params);
    await orgItems.deleteItem(auth.org(req).id, actor(req), kind, slug);
    return reply.code(204).send();
  });

  // ---- channel templates (PLAN §15.1 p.10) ------------------------------------------------------

  app.get('/channel-templates', member, async (req) => ({ templates: await templates.list(auth.org(req).id) }));

  app.get('/channel-templates/:slug', member, async (req) => {
    const { slug } = z.object({ slug: slugSchema }).parse(req.params);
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
    const { channelId } = z.object({ channelId: z.string().uuid() }).parse(req.params);
    return templates.pins(auth.user(req).id, auth.org(req).id, channelId);
  });

  app.delete('/channels/:channelId/pins/:pinId', member, async (req) => {
    const { channelId, pinId } = z.object({ channelId: z.string().uuid(), pinId: z.string().uuid() }).parse(req.params);
    return { pins: await templates.unpin(auth.user(req).id, auth.org(req).id, channelId, pinId) };
  });
}
