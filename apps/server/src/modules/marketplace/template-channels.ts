import { readFile } from 'node:fs/promises';
import {
  CHANNEL_TEMPLATE_KIND,
  PREVIEW_FEATURE_IDS,
  createChannelFromTemplateBodySchema,
  renderTemplateVariables,
  roleAtLeast,
  templateVariables,
  type CanvasDocument,
  type Channel,
  type ChannelPin,
  type ChannelTemplateSpec,
  type ChannelTemplateType,
  type ChannelTemplateVariable,
  type Id,
  type OrgRole,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, HttpError, notFound, resolveItemFile, sm } from '../../sdk.ts';
import { channelTemplateManifestSchema, type ChannelTemplateManifest } from './channel-template.ts';
import type { MarketplaceServiceImpl } from './service.ts';

/**
 * PLAN §15.1 p.10: "New channel from a template": template picker data, preview and the creation flow
 * (channel + canvas + agents + pins + TTL). Templates must be installed in the org (admins can
 * install one right from the picker; installing also installs the template's agents, workflows
 * and automations as dependencies).
 */

// ---- views ---------------------------------------------------------------------------------

export interface TemplateVariableView extends ChannelTemplateVariable {
  builtin: boolean;
}

export interface ChannelTemplateView {
  slug: string;
  name: string;
  description: string;
  icon: string | null;
  source: 'builtin' | 'org';
  latestVersion: string;
  /** version installed in the org (null = available in the marketplace only) */
  installedVersion: string | null;
  enabled: boolean;
  type: ChannelTemplateType;
  visibility: 'public' | 'private';
  namePattern: string;
  topic: string;
  ttlDays: number | null;
  /** variables to ask for (the built-in `name` first when the template uses it) */
  variables: TemplateVariableView[];
  canvas: { title: string; body: string } | null;
  agents: { slug: string; name: string }[];
  workflows: { slug: string; name: string }[];
  automations: { slug: string; name: string }[];
}

/** Channel header pin (contracts `ChannelPin`). */
export type ChannelPinView = ChannelPin;

export interface TemplateInstanceView {
  slug: string;
  version: string;
  name: string;
  icon: string | null;
  createdAt: string;
}

export interface RenderedTemplate {
  channelName: string;
  topic: string;
  canvas: { title: string; body: string } | null;
  /** required variables that are still empty */
  missing: string[];
}

export interface CreateFromTemplateResult {
  channel: { id: Id; name: string };
  canvas: CanvasDocument | null;
  pins: ChannelPinView[];
  agents: { slug: string; id: Id | null }[];
  ttlDays: number | null;
  /** what could not be done (missing agent, unavailable workflow, TTL not supported …) */
  warnings: string[];
}

declare module '@hive/contracts' {
  interface HiveEventMap {
    /** pins of a channel changed (channel audience) */
    'marketplace.channel.pins.changed': { channelId: Id; pins: ChannelPinView[] };
  }
}

const NAME_VARIABLE: ChannelTemplateVariable = { key: 'name', label: 'Nazwa', required: true };

/** Channel name from rendered text: lowercase ASCII letters, digits and dashes, max 80. */
export function channelNameFrom(text: string): string {
  const s = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80)
    .replace(/[-_]+$/g, '');
  return s || 'kanal';
}

/** Variables the form asks for: built-in `name` (when used and not declared) + declared ones. */
export function formVariables(spec: ChannelTemplateSpec, canvasText: string): TemplateVariableView[] {
  const declared = spec.variables.map((v) => ({ ...v, builtin: false }));
  const used = new Set([...templateVariables(spec.namePattern), ...templateVariables(spec.topic), ...templateVariables(canvasText), ...templateVariables(spec.canvas?.title ?? '')]);
  if (used.has('name') && !declared.some((v) => v.key === 'name')) return [{ ...NAME_VARIABLE, builtin: true }, ...declared];
  return declared;
}

/** YYYY-MM-DD of `now` in `timeZone` (an invalid / missing zone → the server's local date). */
export function localDate(now: Date, timeZone?: string): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
      const s = `${get('year')}-${get('month')}-${get('day')}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    } catch {
      // unknown zone: fall through
    }
  }
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Placeholder of an empty optional variable inside the channel document. */
export const EMPTY_VALUE_TEXT = 'to be decided';

/**
 * A one-line text with empty variables left out: `Sprint 4 (2026-11-30 – ): ` → `Sprint 4 (from
 * 2026-11-30)`; empty brackets, dangling separators and a trailing colon go away.
 */
export function tidyLine(text: string): string {
  let s = text.replace(/\s+/g, ' ');
  s = s.replace(/\(\s*[–-]?\s*\)/g, '');
  s = s.replace(/\(\s*([^()]*?\S)\s*[–-]\s*\)/g, '(from $1)');
  s = s.replace(/\(\s*[–-]\s*([^()]*?\S)\s*\)/g, '(until $1)');
  s = s.replace(/\s+([:,)])/g, '$1').replace(/\(\s+/g, '(');
  s = s.replace(/(?:\s*[:·,–-])+\s*$/u, '').replace(/^\s*(?:[:·,–-]\s*)+/u, '');
  s = s.replace(/\s*·\s*(?=·|$)/g, '');
  return s.replace(/\s{2,}/g, ' ').trim();
}

/** Pure rendering of a template for given inputs (used by preview and create). */
export function renderTemplate(
  spec: ChannelTemplateSpec,
  canvasText: string,
  input: { variables: Record<string, string>; creator: string; project: string | null; now?: Date; timeZone?: string; nameOverride?: string },
): RenderedTemplate {
  const fields = formVariables(spec, canvasText);
  const builtins: Record<string, string> = {
    date: localDate(input.now ?? new Date(), input.timeZone),
    owner: input.creator,
    creator: input.creator,
    project: input.project ?? '–',
  };
  const vars: Record<string, string> = {};
  for (const f of fields) {
    const given = input.variables[f.key]?.trim();
    // defaults may use the built-ins ("{{date}}" = today of the creator)
    vars[f.key] = given || (f.default ? renderTemplateVariables(f.default, builtins).trim() : '');
  }
  const missing = fields.filter((f) => f.required && !vars[f.key]).map((f) => f.key);
  const base: Record<string, string> = { ...builtins, ...vars };
  // empty variables: left out of the name and the topic, "to be decided" in the document
  const channelName = input.nameOverride?.trim() ? channelNameFrom(input.nameOverride) : channelNameFrom(renderTemplateVariables(spec.namePattern, base));
  const all = { ...base, channel: channelName };
  const topic = tidyLine(renderTemplateVariables(spec.topic, all)).slice(0, 250);
  const inDoc = { ...all, ...Object.fromEntries(fields.filter((f) => !vars[f.key]).map((f) => [f.key, EMPTY_VALUE_TEXT])) };
  const canvas = spec.canvas ? { title: tidyLine(renderTemplateVariables(spec.canvas.title, all)).slice(0, 200), body: renderTemplateVariables(canvasText, inDoc) } : null;
  return { channelName, topic, canvas, missing };
}

export function createTemplateChannels(ctx: ModuleContext, marketplace: MarketplaceServiceImpl) {
  const { db, bus } = ctx;

  async function canvasTextOf(m: ChannelTemplateManifest, dir: string | null): Promise<string> {
    const c = m.channelTemplate.canvas;
    if (!c) return '';
    if (c.body !== undefined) return c.body;
    if (!c.entry || !dir) return '';
    const file = await resolveItemFile(dir, c.entry);
    if (file.ok) return readFile(file.path, 'utf8');
    // the catalog index already refuses such a version; this is a second line of defence
    if (file.reason !== 'missing') ctx.log.warn({ dir, entry: c.entry, reason: file.reason }, 'channel template canvas entry is not a file inside its directory; ignoring it');
    return '';
  }

  /** manifest + dir of a template: the installed version, else the latest available one */
  async function templateEntry(orgId: Id, slug: string) {
    const installed = await marketplace.getInstalledItem({ orgId, kind: CHANNEL_TEMPLATE_KIND, slug });
    if (installed) return { manifest: channelTemplateManifestSchema.parse(installed.manifest), dir: installed.dir, installation: installed.installation };
    const item = await marketplace.getItem({ orgId, kind: CHANNEL_TEMPLATE_KIND, slug });
    if (!item || item.manifest.kind !== CHANNEL_TEMPLATE_KIND) return null;
    // getItem resolves `content` from the entry file
    const manifest = item.manifest;
    const c = manifest.channelTemplate.canvas;
    const withBody: ChannelTemplateManifest = c && c.body === undefined ? { ...manifest, channelTemplate: { ...manifest.channelTemplate, canvas: { ...c, body: item.content ?? '' } } } : manifest;
    return { manifest: withBody, dir: null, installation: null };
  }

  async function names(orgId: Id, spec: ChannelTemplateSpec) {
    const agentsSvc = ctx.services.optional('agents');
    const workflowsSvc = ctx.services.optional('workflows');
    const index = await marketplace.orgIndex(orgId);
    const label = (kind: 'agent' | 'workflow' | 'automation', slug: string) => index.latest(kind, slug)?.manifest.name ?? slug;
    const agents = await Promise.all(spec.agents.map(async (slug) => ({ slug, name: (await agentsSvc?.getAgentBySlug(orgId, slug).catch(() => null))?.name ?? label('agent', slug) })));
    const workflows = await Promise.all(
      spec.workflows.map(async (slug) => ({ slug, name: (await workflowsSvc?.getDefinitionBySlug(orgId, slug).catch(() => null))?.name ?? label('workflow', slug) })),
    );
    return { agents, workflows, automations: spec.automations.map((slug) => ({ slug, name: label('automation', slug) })) };
  }

  async function view(orgId: Id, slug: string): Promise<ChannelTemplateView | null> {
    const entry = await templateEntry(orgId, slug);
    if (!entry) return null;
    const items = await marketplace.listAll({ orgId, kind: CHANNEL_TEMPLATE_KIND });
    const item = items.find((i) => i.slug === slug);
    const m = entry.manifest;
    const spec = m.channelTemplate;
    const canvasText = await canvasTextOf(m, entry.dir);
    return {
      slug,
      name: m.name,
      description: m.description,
      icon: m.icon,
      source: item?.source ?? 'builtin',
      latestVersion: item?.latestVersion ?? m.version,
      installedVersion: entry.installation?.version ?? null,
      enabled: entry.installation?.enabled ?? false,
      type: spec.type,
      visibility: spec.visibility,
      namePattern: spec.namePattern,
      topic: spec.topic,
      ttlDays: spec.ttlDays,
      variables: formVariables(spec, canvasText),
      canvas: spec.canvas ? { title: spec.canvas.title, body: canvasText } : null,
      ...(await names(orgId, spec)),
    };
  }

  async function pinsOf(channelId: Id): Promise<ChannelPinView[]> {
    return db<ChannelPinView[]>`
      SELECT id, channel_id, kind, slug, ref_id, label, position FROM channel_pins WHERE channel_id = ${channelId} ORDER BY position, created_at`;
  }

  async function channelFor(userId: Id, orgId: Id, channelId: Id, write: boolean): Promise<Channel> {
    const chat = ctx.services.optional('chat');
    if (!chat) throw new HttpError(503, 'chat_unavailable', sm('chatModuleNotAvailable'));
    const channel = await chat.getChannel(channelId).catch(() => null);
    if (!channel || channel.orgId !== orgId || !(await chat.canRead(userId, channelId))) throw notFound(sm('channelDoesNotExist'));
    if (write && !(await chat.canWrite(userId, channelId))) throw forbidden(sm('cannotChangeChannel'));
    return channel;
  }

  /** agent of a slug; right after installing the template the agents module may still be syncing */
  async function agentBySlug(orgId: Id, slug: string, waitMs: number): Promise<Id | null> {
    const agents = ctx.services.optional('agents');
    if (!agents) return null;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const a = await agents.getAgentBySlug(orgId, slug).catch(() => null);
      if (a) return a.id;
      if (Date.now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function uniqueName(orgId: Id, wanted: string): Promise<string> {
    const chat = ctx.services.optional('chat');
    const taken = new Set((await chat?.listChannels(orgId).catch(() => []))?.map((c) => c.name) ?? []);
    if (!taken.has(wanted)) return wanted;
    for (let i = 2; i < 100; i++) {
      const suffix = `-${i}`;
      const candidate = `${wanted.slice(0, 80 - suffix.length)}${suffix}`;
      if (!taken.has(candidate)) return candidate;
    }
    return wanted;
  }

  return {
    channelNameFrom,

    async list(orgId: Id): Promise<ChannelTemplateView[]> {
      const items = await marketplace.listAll({ orgId, kind: CHANNEL_TEMPLATE_KIND });
      const views = await Promise.all(items.map((i) => view(orgId, i.slug)));
      return views.filter((v): v is ChannelTemplateView => v !== null).sort((a, b) => Number(b.installedVersion !== null) - Number(a.installedVersion !== null) || a.name.localeCompare(b.name, 'pl'));
    },

    get: view,

    async preview(orgId: Id, user: { name: string }, body: unknown): Promise<RenderedTemplate> {
      const input = createChannelFromTemplateBodySchema.parse(body);
      const entry = await templateEntry(orgId, input.slug);
      if (!entry) throw notFound(sm('templateNotFound', { slug: input.slug }));
      const project = input.projectId ? await ctx.identity.getProject(input.projectId).catch(() => null) : null;
      return renderTemplate(entry.manifest.channelTemplate, await canvasTextOf(entry.manifest, entry.dir), {
        variables: input.variables,
        creator: user.name,
        project: project?.orgId === orgId ? project.name : null,
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        ...(input.name ? { nameOverride: input.name } : {}),
      });
    },

    async create(orgId: Id, user: { id: Id; name: string; role: OrgRole }, body: unknown): Promise<CreateFromTemplateResult> {
      const input = createChannelFromTemplateBodySchema.parse(body);
      const chat = ctx.services.optional('chat');
      if (!chat?.createChannel) throw new HttpError(503, 'chat_unavailable', sm('chatModuleNotAvailable'));
      const warnings: string[] = [];

      // 1. the template must be installed (admins install it on the fly, with its dependencies)
      let installed = await marketplace.getInstalledItem({ orgId, kind: CHANNEL_TEMPLATE_KIND, slug: input.slug });
      let justInstalled = false;
      if (!installed) {
        if (!roleAtLeast(user.role, 'admin')) throw forbidden(sm('templateNotInstalledOrganizationAskAdmin'));
        if (!(await marketplace.orgIndex(orgId)).has(CHANNEL_TEMPLATE_KIND, input.slug)) throw notFound(sm('templateNotFound', { slug: input.slug }));
        await marketplace.installWithPlan({ orgId, kind: CHANNEL_TEMPLATE_KIND, slug: input.slug, actingUserId: user.id, ...(input.version ? { version: input.version } : {}) });
        installed = await marketplace.getInstalledItem({ orgId, kind: CHANNEL_TEMPLATE_KIND, slug: input.slug });
        justInstalled = true;
      }
      if (!installed) throw notFound(sm('templateNotFound', { slug: input.slug }));
      if (!installed.installation.enabled) throw new HttpError(409, 'disabled', sm('templateTurnedOffOrganization'));
      if (input.version && input.version !== installed.installation.version) {
        throw badRequest(sm('templateVersionInstalled', { installed: installed.installation.version, version: input.version }));
      }
      const manifest = channelTemplateManifestSchema.parse(installed.manifest);
      const spec = manifest.channelTemplate;

      // 2. render
      const project = input.projectId ? await ctx.identity.getProject(input.projectId).catch(() => null) : null;
      if (input.projectId && project?.orgId !== orgId) throw badRequest(sm('unknownProject'));
      const canvasText = await canvasTextOf(manifest, installed.dir);
      const tz = input.timeZone ? { timeZone: input.timeZone } : {};
      const rendered = renderTemplate(spec, canvasText, { variables: input.variables, creator: user.name, project: project?.name ?? null, ...tz, ...(input.name ? { nameOverride: input.name } : {}) });
      if (rendered.missing.length) {
        const labels = formVariables(spec, canvasText)
          .filter((v) => rendered.missing.includes(v.key))
          .map((v) => v.label);
        throw badRequest(sm('fillIn', { fields: labels.join(', ') }), { missing: rendered.missing });
      }
      // 3. agents (members of the new channel)
      const agents: { slug: string; id: Id | null }[] = [];
      for (const slug of spec.agents) {
        const id = await agentBySlug(orgId, slug, justInstalled ? 3000 : 0);
        agents.push({ slug, id });
        if (!id) warnings.push(`Agent "${slug}" is not available in the organization; it was not added to the channel`);
      }

      // 4. channel (+ TTL); a taken generated name gets a numeric suffix (archived channels keep theirs)
      const members = agents.flatMap((a) => (a.id ? [{ kind: 'agent' as const, id: a.id }] : []));
      let name = input.name ? rendered.channelName : await uniqueName(orgId, rendered.channelName);
      let final = rendered;
      let created: { id: Id; name: string } | null = null;
      for (let attempt = 0; !created; attempt++) {
        final =
          name === rendered.channelName ? rendered : renderTemplate(spec, canvasText, { variables: input.variables, creator: user.name, project: project?.name ?? null, ...tz, nameOverride: name });
        try {
          created = await chat.createChannel({
            orgId,
            userId: user.id,
            name,
            kind: spec.visibility,
            topic: final.topic,
            projectId: project?.id ?? null,
            members,
            ...(spec.ttlDays !== null ? { ttlDays: spec.ttlDays } : {}),
            templateSlug: input.slug,
          });
        } catch (err) {
          const taken = err instanceof HttpError && err.status === 400 && /already exists/.test(err.message);
          if (!taken || input.name || attempt >= 8) throw err;
          const suffix = `-${attempt + 2}`;
          name = `${rendered.channelName.slice(0, 80 - suffix.length)}${suffix}`;
        }
      }
      const channelId = created.id;
      let ttlDays: number | null = null;
      if (spec.ttlDays !== null) {
        const ch = await chat.getChannel(channelId).catch(() => null);
        ttlDays = ch?.ttlDays ?? null;
        if (ttlDays !== spec.ttlDays) warnings.push(`Could not set the channel lifetime (${spec.ttlDays} days); the chat server does not support it`);
      }

      // 5. canvas
      let canvas: CanvasDocument | null = null;
      if (final.canvas) {
        const canvasSvc = ctx.services.optional('canvas');
        if (!canvasSvc) warnings.push('The channel document is not available on this server; the starting document was skipped');
        else if (!(await (ctx.services.optional('features')?.isOrgEnabled(PREVIEW_FEATURE_IDS.canvas, orgId) ?? Promise.resolve(true)).catch(() => false))) {
          // the preview feature is switched off for the org: REST, agent and MCP tools refuse it too
          warnings.push('The channel document is turned off in this organization; the starting document was skipped');
        } else {
          const res = await canvasSvc.set(channelId, { body: final.canvas.body, title: final.canvas.title || `#${name}`, expectedRevision: 0 }, { kind: 'user', id: user.id }).catch((err: unknown) => {
            ctx.log.warn({ err, channelId }, 'template canvas failed');
            return null;
          });
          if (res?.ok) canvas = res.canvas;
          else warnings.push('Could not create the channel document');
        }
      }

      // 6. pins
      const workflowsSvc = ctx.services.optional('workflows');
      let position = 0;
      for (const slug of spec.workflows) {
        const def = await workflowsSvc?.getDefinitionBySlug(orgId, slug).catch(() => null);
        if (!def) warnings.push(`Workflow "${slug}" is not available in the organization; a link to the marketplace was pinned`);
        await db`
          INSERT INTO channel_pins (org_id, channel_id, kind, slug, ref_id, label, position, created_by)
          VALUES (${orgId}, ${channelId}, 'workflow', ${slug}, ${def?.id ?? null}, ${def?.name ?? slug}, ${position++}, ${user.id})
          ON CONFLICT (channel_id, kind, slug) DO NOTHING`;
      }
      const orgAutomations = spec.automations.length
        ? await ctx.services
            .optional('automations')
            ?.listAutomations(orgId)
            .catch(() => [])
        : [];
      for (const slug of spec.automations) {
        // the automation installed from the catalog (oldest first)
        const auto = (orgAutomations ?? []).filter((a) => a.catalogSlug === slug).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
        if (!auto) warnings.push(`Automation "${slug}" is not available in the organization; a link to the marketplace was pinned`);
        await db`
          INSERT INTO channel_pins (org_id, channel_id, kind, slug, ref_id, label, position, created_by)
          VALUES (${orgId}, ${channelId}, 'automation', ${slug}, ${auto?.id ?? null}, ${auto?.name ?? slug}, ${position++}, ${user.id})
          ON CONFLICT (channel_id, kind, slug) DO NOTHING`;
      }
      await db`
        INSERT INTO channel_template_instances (channel_id, org_id, slug, version, source, variables, created_by)
        VALUES (${channelId}, ${orgId}, ${input.slug}, ${installed.installation.version}, ${installed.installation.source}, ${db.json(input.variables)}, ${user.id})
        ON CONFLICT (channel_id) DO NOTHING`;
      const pins = await pinsOf(channelId);
      if (pins.length) await bus.emit('marketplace.channel.pins.changed', { channelId, pins }, { audience: [{ channel: channelId }, { topic: `channel:${channelId}` }] });
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: user.id },
        action: 'marketplace.channel_template.apply',
        target: `channel:${channelId}`,
        data: { slug: input.slug, version: installed.installation.version, warnings: warnings.length },
      });
      return { channel: { id: channelId, name: created.name }, canvas, pins, agents, ttlDays, warnings };
    },

    async pins(userId: Id, orgId: Id, channelId: Id): Promise<{ pins: ChannelPinView[]; template: TemplateInstanceView | null }> {
      await channelFor(userId, orgId, channelId, false);
      const [inst] = await db<{ slug: string; version: string; createdAt: string }[]>`
        SELECT slug, version, created_at FROM channel_template_instances WHERE channel_id = ${channelId}`;
      let template: TemplateInstanceView | null = null;
      if (inst) {
        const entry = (await marketplace.orgIndex(orgId)).get(CHANNEL_TEMPLATE_KIND, inst.slug, inst.version);
        template = { ...inst, name: entry?.manifest.name ?? inst.slug, icon: entry?.manifest.icon ?? null };
      }
      return { pins: await pinsOf(channelId), template };
    },

    async unpin(userId: Id, orgId: Id, channelId: Id, pinId: Id): Promise<ChannelPinView[]> {
      await channelFor(userId, orgId, channelId, true);
      const removed = await db`DELETE FROM channel_pins WHERE id = ${pinId} AND channel_id = ${channelId} RETURNING id`;
      if (!removed.length) throw notFound(sm('pinNotFound'));
      const pins = await pinsOf(channelId);
      await bus.emit('marketplace.channel.pins.changed', { channelId, pins }, { audience: [{ channel: channelId }, { topic: `channel:${channelId}` }] });
      return pins;
    },
  };
}

export type TemplateChannels = ReturnType<typeof createTemplateChannels>;
