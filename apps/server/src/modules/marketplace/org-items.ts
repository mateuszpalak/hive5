import semver from 'semver';
import { z } from 'zod';
import type { Id, Installation, JsonObject, OrgRole } from '@hive/contracts';
import { roleAtLeast } from '@hive/contracts';
import { channelTemplateSpecSchema } from '@hive/contracts';
import { dependencyRefSchema, semverSchema, slugSchema } from '@hive/plugin-sdk';
import { safeParseCatalogManifest, type CatalogManifest } from './channel-template.ts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, slugify } from '../../sdk.ts';
import { validateContent } from './catalog.ts';
import { automationFileSchema, automationRefs, buildSkillMd, parseFrontmatterDoc, workflowAgentSlugs, workflowAppSlugs, workflowFileSchema } from './formats.ts';
import { ORG_ITEM_KINDS, type OrgItemKind } from './kinds.ts';
import { hashFiles } from './hash.ts';
import type { MarketplaceServiceImpl } from './service.ts';
import type { OrgItemEditable, OrgItemSummary, OrgItemVersion } from './types.ts';

const ENTRY: Record<OrgItemKind, string> = {
  skill: 'SKILL.md',
  guideline: 'GUIDELINE.md',
  workflow: 'workflow.json',
  automation: 'automation.json',
  agent: 'AGENT.md',
  'channel-template': 'CANVAS.md',
};

const deps = z
  .object({
    skills: z.array(dependencyRefSchema).default([]),
    apps: z.array(dependencyRefSchema).default([]),
    agents: z.array(dependencyRefSchema).default([]),
    guidelines: z.array(dependencyRefSchema).default([]),
    workflows: z.array(dependencyRefSchema).default([]),
  })
  .partial();

const agentFields = z.object({
  role: z.string().trim().min(1).max(200),
  persona: z.string().max(4000).default(''),
  model: z.string().default('sonnet'),
  provider: z.string().default('claude'),
  permissions: z.enum(['read_only', 'ask_first', 'full']).default('ask_first'),
  skills: z.array(slugSchema).default([]),
  apps: z.array(slugSchema).default([]),
  avatar: z.string().max(16).nullable().default(null),
});

/** channel-template spec edited in the UI; the starting canvas is the item's `content` (CANVAS.md) */
const channelTemplateFields = channelTemplateSpecSchema.omit({ canvas: true }).extend({
  canvasTitle: z.string().trim().max(200).default(''),
});

const editable = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(''),
  category: z.string().trim().max(60).default('general'),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  icon: z.string().max(16).nullable().default(null),
  /** main content (SKILL.md body without frontmatter, GUIDELINE.md, workflow.json, automation.json, AGENT.md) */
  content: z.string().max(200_000),
  dependencies: deps.optional(),
  agent: agentFields.optional(),
  guideline: z.object({ appliesTo: z.array(z.string().trim().min(1).max(40)).max(20).default([]) }).optional(),
  channelTemplate: channelTemplateFields.optional(),
};

export const createOrgItemSchema = z.object({
  kind: z.enum(ORG_ITEM_KINDS),
  slug: slugSchema.optional(),
  version: semverSchema.default('0.1.0'),
  ...editable,
});
export type CreateOrgItemInput = z.input<typeof createOrgItemSchema>;

export const updateOrgItemSchema = z.object({
  name: editable.name.optional(),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().max(60).optional(),
  tags: editable.tags.optional(),
  icon: editable.icon.optional(),
  content: editable.content.optional(),
  dependencies: deps.optional(),
  agent: agentFields.partial().optional(),
  guideline: z.object({ appliesTo: z.array(z.string().trim().min(1).max(40)).max(20) }).optional(),
  channelTemplate: channelTemplateFields.partial().optional(),
});
export type UpdateOrgItemInput = z.input<typeof updateOrgItemSchema>;

interface Actor {
  id: Id;
  name: string;
  role: OrgRole;
}

interface BuildInput {
  kind: OrgItemKind;
  slug: string;
  version: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  icon: string | null;
  content: string;
  author: string;
  dependencies: z.infer<typeof deps>;
  agent?: z.infer<typeof agentFields>;
  channelTemplate?: z.infer<typeof channelTemplateFields>;
  appliesTo: string[];
  changelog: { version: string; date?: string; notes: string }[];
}

const uniq = (xs: string[]) => [...new Set(xs)];

/** Build manifest + files of an org item version and validate both. Throws 400 with a Polish message. */
export async function buildOrgVersion(input: BuildInput): Promise<{ manifest: CatalogManifest; raw: JsonObject; files: Record<string, string>; sha256: string }> {
  const entry = ENTRY[input.kind];
  const files: Record<string, string> = {};
  const d = { skills: [], apps: [], agents: [], guidelines: [], workflows: [], ...input.dependencies } as Required<z.infer<typeof deps>>;
  const kindSection: JsonObject = {};
  switch (input.kind) {
    case 'skill': {
      if (!input.description.trim()) throw badRequest('Skill wymaga opisu (description) — agent używa go, by zdecydować, kiedy sięgnąć po skill');
      // users edit the body; pasted frontmatter is accepted (extra keys such as allowed-tools are kept)
      const doc = parseFrontmatterDoc(input.content);
      files[entry] = buildSkillMd(input.slug, input.description, doc.body, doc.frontmatter);
      kindSection['skill'] = { entry };
      break;
    }
    case 'guideline':
      files[entry] = input.content;
      kindSection['guideline'] = { entry, appliesTo: input.appliesTo };
      break;
    case 'agent': {
      if (!input.agent) throw badRequest('Agent wymaga roli (agent.role)');
      files[entry] = input.content;
      kindSection['agent'] = { ...input.agent, instructionsFile: entry };
      break;
    }
    case 'workflow': {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input.content);
      } catch {
        throw badRequest('workflow.json: niepoprawny JSON');
      }
      const wf = workflowFileSchema.safeParse(parsed);
      if (!wf.success) throw badRequest(`workflow.json: ${wf.error.issues.map((i) => i.message).join('; ')}`);
      d.agents = uniq([...d.agents, ...workflowAgentSlugs(wf.data)]);
      d.apps = uniq([...d.apps, ...workflowAppSlugs(wf.data)]);
      files[entry] = `${JSON.stringify(parsed, null, 2)}\n`;
      kindSection['workflow'] = { entry };
      break;
    }
    case 'automation': {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input.content);
      } catch {
        throw badRequest('automation.json: niepoprawny JSON');
      }
      const au = automationFileSchema.safeParse(parsed);
      if (!au.success) throw badRequest(`automation.json: ${au.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      const refs = automationRefs(au.data);
      d.agents = uniq([...d.agents, ...refs.agents]);
      d.apps = uniq([...d.apps, ...refs.apps]);
      d.workflows = uniq([...d.workflows, ...refs.workflows]);
      files[entry] = `${JSON.stringify(parsed, null, 2)}\n`;
      kindSection['automation'] = { entry };
      break;
    }
    case 'channel-template': {
      if (!input.channelTemplate) throw badRequest('Szablon kanału wymaga ustawień (channelTemplate)');
      const { canvasTitle, ...spec } = input.channelTemplate;
      const hasCanvas = input.content.trim() !== '';
      if (hasCanvas) files[entry] = input.content.replace(/\r\n?/g, '\n');
      kindSection['channelTemplate'] = { ...spec, canvas: hasCanvas ? { title: canvasTitle, entry } : null } as unknown as JsonObject;
      break;
    }
  }
  const raw: JsonObject = {
    schemaVersion: 1,
    kind: input.kind,
    slug: input.slug,
    name: input.name,
    version: input.version,
    description: input.description,
    author: input.author,
    icon: input.icon,
    category: input.category || 'general',
    tags: input.tags,
    changelog: input.changelog,
    dependencies: { skills: d.skills, apps: d.apps, agents: d.agents, guidelines: d.guidelines, ...(d.workflows.length ? { workflows: d.workflows } : {}) },
    ...kindSection,
  };
  const parsed = safeParseCatalogManifest(raw);
  if (!parsed.success) throw badRequest(`Niepoprawny manifest: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  try {
    await validateContent(parsed.data, async (p) => files[p] ?? null);
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  return { manifest: parsed.data, raw, files, sha256: hashFiles(files) };
}

/** editable channel-template fields of a stored manifest */
function templateFieldsFromManifest(raw: unknown): z.infer<typeof channelTemplateFields> {
  const spec = channelTemplateSpecSchema.parse(raw ?? {});
  const { canvas, ...rest } = spec;
  return { ...rest, canvasTitle: canvas?.title ?? '' };
}

type OrgItemRow = OrgItemVersion;

export function createOrgItems(ctx: ModuleContext, marketplace: MarketplaceServiceImpl) {
  const { db } = ctx;

  function toEditable(row: OrgItemRow): OrgItemEditable {
    const m = row.manifest as { kind: OrgItemKind; category?: string; tags?: string[]; icon?: string | null };
    const entry = ENTRY[m.kind];
    const text = row.files[entry] ?? '';
    return {
      ...row,
      entry,
      content: m.kind === 'skill' ? parseFrontmatterDoc(text).body : text,
      category: m.category ?? 'general',
      tags: m.tags ?? [],
      icon: m.icon ?? null,
    };
  }

  async function getRow(orgId: Id, id: Id): Promise<OrgItemRow> {
    const [row] = await db<OrgItemRow[]>`SELECT * FROM marketplace_org_items WHERE id = ${id} AND org_id = ${orgId}`;
    if (!row) throw notFound('Nie znaleziono elementu organizacji');
    return row;
  }

  function assertCanEdit(row: { createdBy: Id | null }, actor: Actor) {
    if (row.createdBy !== actor.id && !roleAtLeast(actor.role, 'admin')) throw forbidden('Tylko autor albo administrator może edytować ten element');
  }

  function inputFromRow(row: OrgItemRow): Omit<BuildInput, 'version' | 'changelog' | 'author'> {
    const m = row.manifest as Record<string, unknown>;
    const kind = m['kind'] as OrgItemKind;
    const e = toEditable(row);
    const rawDeps = (m['dependencies'] ?? {}) as z.infer<typeof deps>;
    return {
      kind,
      slug: row.slug,
      name: row.name,
      description: row.description,
      category: e.category,
      tags: e.tags,
      icon: e.icon,
      content: e.content,
      dependencies: rawDeps,
      ...(kind === 'agent' ? { agent: agentFields.parse(m['agent'] ?? {}) } : {}),
      ...(kind === 'channel-template' ? { channelTemplate: templateFieldsFromManifest(m['channelTemplate']) } : {}),
      appliesTo: (m['guideline'] as { appliesTo?: string[] } | undefined)?.appliesTo ?? [],
    };
  }

  async function lastPublished(orgId: Id, kind: string, slug: string): Promise<OrgItemRow | null> {
    const rows = await db<OrgItemRow[]>`
      SELECT * FROM marketplace_org_items WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug} AND status = 'published'`;
    return rows.sort((a, b) => semver.rcompare(a.version, b.version))[0] ?? null;
  }

  return {
    async list(orgId: Id, kind?: OrgItemKind): Promise<OrgItemSummary[]> {
      const rows = await db<(OrgItemRow & { installedVersion: string | null; icon: string | null })[]>`
        SELECT o.id, o.kind, o.slug, o.version, o.status, o.name, o.description, o.created_by, o.updated_at, o.published_at,
               o.manifest->>'icon' AS icon, i.version AS installed_version
        FROM marketplace_org_items o
        LEFT JOIN installations i ON i.org_id = o.org_id AND i.kind = o.kind AND i.slug = o.slug
        WHERE o.org_id = ${orgId} ${kind ? db`AND o.kind = ${kind}` : db``}`;
      const groups = new Map<string, OrgItemSummary>();
      const sorted = [...rows].sort((a, b) => semver.rcompare(a.version, b.version));
      for (const r of sorted) {
        const key = `${r.kind}:${r.slug}`;
        let g = groups.get(key);
        if (!g) {
          g = {
            kind: r.kind,
            slug: r.slug,
            name: r.name,
            description: r.description,
            icon: r.icon,
            latestPublished: null,
            draft: null,
            versions: [],
            createdBy: r.createdBy,
            installedVersion: r.installedVersion,
          };
          groups.set(key, g);
        }
        g.versions.push({ id: r.id, version: r.version, status: r.status, publishedAt: r.publishedAt });
        if (r.status === 'draft') g.draft = { id: r.id, version: r.version, updatedAt: r.updatedAt };
        if (r.status === 'published' && !g.latestPublished) g.latestPublished = r.version;
      }
      return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'));
    },

    async get(orgId: Id, id: Id): Promise<OrgItemEditable> {
      return toEditable(await getRow(orgId, id));
    },

    async create(orgId: Id, actor: Actor, body: unknown): Promise<OrgItemEditable> {
      const input = createOrgItemSchema.parse(body);
      const slug = input.slug ?? slugify(input.name);
      if (!slugSchema.safeParse(slug).success) throw badRequest('Nie udało się utworzyć slugu z nazwy — podaj slug ręcznie');
      const index = (await marketplace.catalog()).index;
      if (index.has(input.kind, slug)) throw conflict(`Element „${slug}” istnieje już w katalogu Hive5 — wybierz inny slug`);
      const [exists] = await db`SELECT 1 FROM marketplace_org_items WHERE org_id = ${orgId} AND kind = ${input.kind} AND slug = ${slug} LIMIT 1`;
      if (exists) throw conflict(`Element „${slug}” już istnieje w marketplace organizacji`);
      const built = await buildOrgVersion({
        kind: input.kind,
        slug,
        version: input.version,
        name: input.name,
        description: input.description,
        category: input.category,
        tags: input.tags,
        icon: input.icon,
        content: input.content,
        author: actor.name,
        dependencies: input.dependencies ?? {},
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.channelTemplate ? { channelTemplate: input.channelTemplate } : {}),
        appliesTo: input.guideline?.appliesTo ?? [],
        changelog: [],
      });
      const [row] = await db<OrgItemRow[]>`
        INSERT INTO marketplace_org_items (org_id, kind, slug, version, status, name, description, manifest, files, sha256, created_by)
        VALUES (${orgId}, ${input.kind}, ${slug}, ${input.version}, 'draft', ${input.name}, ${input.description},
                ${db.json(built.raw)}, ${db.json(built.files)}, ${built.sha256}, ${actor.id})
        RETURNING *`;
      await ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'marketplace.org_item.create', target: `${input.kind}:${slug}` });
      return toEditable(row!);
    },

    async update(orgId: Id, actor: Actor, id: Id, body: unknown): Promise<OrgItemEditable> {
      const patch = updateOrgItemSchema.parse(body);
      const row = await getRow(orgId, id);
      assertCanEdit(row, actor);
      if (row.status !== 'draft') throw conflict('Opublikowana wersja jest niezmienna — utwórz nową wersję');
      const base = inputFromRow(row);
      const m = row.manifest as { changelog?: BuildInput['changelog']; author?: string };
      const built = await buildOrgVersion({
        ...base,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.dependencies !== undefined ? { dependencies: patch.dependencies } : {}),
        ...(patch.agent !== undefined && base.agent ? { agent: agentFields.parse({ ...base.agent, ...patch.agent }) } : {}),
        ...(patch.agent !== undefined && !base.agent ? { agent: agentFields.parse(patch.agent) } : {}),
        ...(patch.guideline ? { appliesTo: patch.guideline.appliesTo } : {}),
        ...(patch.channelTemplate !== undefined ? { channelTemplate: channelTemplateFields.parse({ ...base.channelTemplate, ...patch.channelTemplate }) } : {}),
        version: row.version,
        author: m.author ?? actor.name,
        changelog: m.changelog ?? [],
      });
      const [updated] = await db<OrgItemRow[]>`
        UPDATE marketplace_org_items SET name = ${built.manifest.name}, description = ${built.manifest.description},
               manifest = ${db.json(built.raw)}, files = ${db.json(built.files)}, sha256 = ${built.sha256}
        WHERE id = ${id} RETURNING *`;
      return toEditable(updated!);
    },

    /** "Publikuj do marketplace organizacji" — the draft becomes an immutable version. */
    async publish(orgId: Id, actor: Actor, id: Id, notes: string): Promise<OrgItemEditable> {
      const row = await getRow(orgId, id);
      assertCanEdit(row, actor);
      if (row.status !== 'draft') throw conflict('Ta wersja jest już opublikowana');
      const prev = await lastPublished(orgId, row.kind, row.slug);
      if (prev && !semver.gt(row.version, prev.version)) throw conflict(`Wersja ${row.version} musi być wyższa niż ${prev.version}`);
      const prevLog = ((prev?.manifest as { changelog?: BuildInput['changelog'] } | undefined)?.changelog ?? []).filter((c) => c.version !== row.version);
      const entry = { version: row.version, date: new Date().toISOString().slice(0, 10), notes: notes.trim() || (prev ? 'Nowa wersja' : 'Pierwsza wersja') };
      const manifest = { ...(row.manifest as JsonObject), changelog: [entry, ...prevLog] };
      const [published] = await db<OrgItemRow[]>`
        UPDATE marketplace_org_items SET status = 'published', published_at = now(), manifest = ${db.json(manifest)}
        WHERE id = ${id} AND status = 'draft' RETURNING *`;
      if (!published) throw conflict('Ta wersja jest już opublikowana');
      await marketplace.materializeOrgVersion(orgId, published);
      await ctx.bus.emit(
        'marketplace.item.published',
        { orgId, kind: published.kind as Installation['kind'], slug: published.slug, version: published.version, publishedBy: actor.id },
        { audience: { org: orgId } },
      );
      await ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'marketplace.org_item.publish', target: `${row.kind}:${row.slug}`, data: { version: row.version } });
      return toEditable(published);
    },

    /** Start a new draft version from the latest published one. Returns the existing draft when there is one. */
    async newVersion(orgId: Id, actor: Actor, kind: OrgItemKind, slug: string, bump: 'patch' | 'minor' | 'major'): Promise<OrgItemEditable> {
      const [draft] = await db<OrgItemRow[]>`
        SELECT * FROM marketplace_org_items WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug} AND status = 'draft'`;
      if (draft) return toEditable(draft);
      const prev = await lastPublished(orgId, kind, slug);
      if (!prev) throw notFound('Nie znaleziono opublikowanej wersji');
      assertCanEdit(prev, actor);
      const version = semver.inc(prev.version, bump)!;
      const [row] = await db<OrgItemRow[]>`
        INSERT INTO marketplace_org_items (org_id, kind, slug, version, status, name, description, manifest, files, sha256, created_by)
        VALUES (${orgId}, ${kind}, ${slug}, ${version}, 'draft', ${prev.name}, ${prev.description},
                ${db.json({ ...(prev.manifest as JsonObject), version })}, ${db.json(prev.files)}, ${prev.sha256}, ${prev.createdBy ?? actor.id})
        RETURNING *`;
      return toEditable(row!);
    },

    async deleteDraft(orgId: Id, actor: Actor, id: Id): Promise<void> {
      const row = await getRow(orgId, id);
      assertCanEdit(row, actor);
      if (row.status !== 'draft') throw conflict('Opublikowanej wersji nie można usunąć — usuń cały element');
      await db`DELETE FROM marketplace_org_items WHERE id = ${id}`;
    },

    /** Delete an org item with all its versions (only when it is not installed). */
    async deleteItem(orgId: Id, actor: Actor, kind: OrgItemKind, slug: string): Promise<void> {
      const rows = await db<OrgItemRow[]>`SELECT * FROM marketplace_org_items WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug}`;
      if (rows.length === 0) throw notFound('Nie znaleziono elementu organizacji');
      for (const r of rows) assertCanEdit(r, actor);
      const [installed] = await db`SELECT 1 FROM installations WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug}`;
      if (installed) throw conflict('Element jest zainstalowany — najpierw go odinstaluj');
      await db`DELETE FROM marketplace_org_items WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug}`;
      await ctx.audit({ orgId, actor: { kind: 'user', id: actor.id }, action: 'marketplace.org_item.delete', target: `${kind}:${slug}` });
    },
  };
}

export type OrgItems = ReturnType<typeof createOrgItems>;
