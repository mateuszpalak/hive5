import semver from 'semver';
import { z } from 'zod';
import { CHANNEL_TEMPLATE_KIND, MARKETPLACE_KINDS, channelTemplateSpecSchema, itemPathSchema } from '@hive/contracts';

/**
 * Marketplace manifest (`manifest.json`) for every item kind.
 *
 * Layout on disk (immutable versions):
 *   catalog/<kind>s/<slug>/<version>/manifest.json   (+ SKILL.md / agent.md / workflow.json …)
 *   plugins/<slug>/<version>/manifest.json + index.ts   (code plugins: provider, app)
 *
 * `sha256` is the content hash of every file in the version dir except manifest.json
 * (see `hashPluginDir` in `@hive/plugin-sdk/node`).
 */

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const slugSchema = z.string().regex(SLUG_RE, 'slug: lowercase letters, digits and hyphens');

export const semverSchema = z.string().refine((v) => semver.valid(v) !== null && semver.clean(v) === v, 'invalid semver version');

export const semverRangeSchema = z.string().refine((v) => semver.validRange(v) !== null, 'invalid semver range');

/** "slug" or "slug@^1.2.0" */
export const dependencyRefSchema = z.string().refine((v) => {
  const [slug, range, ...rest] = v.split('@');
  if (rest.length > 0 || !slug || !SLUG_RE.test(slug)) return false;
  return range === undefined || semver.validRange(range) !== null;
}, 'dependency: "slug" or "slug@range"');

export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/, 'sha256: 64 hex characters');

export const changelogEntrySchema = z.object({
  version: semverSchema,
  date: z.string().optional(),
  notes: z.string(),
});

/**
 * Declarative settings field rendered as a form in the UI (apps/providers/automations).
 * `project` / `channel` are pickers of the org's projects / chat channels (value = id).
 */
export const settingsFieldSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string(),
  type: z.enum(['string', 'secret', 'number', 'boolean', 'select', 'url', 'project', 'channel']),
  required: z.boolean().default(false),
  help: z.string().optional(),
  placeholder: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
export type SettingsField = z.infer<typeof settingsFieldSchema>;

const baseManifest = {
  schemaVersion: z.literal(1).default(1),
  slug: slugSchema,
  name: z.string().min(1).max(120),
  version: semverSchema,
  description: z.string().max(2000).default(''),
  author: z.string().default('Hive5'),
  icon: z.string().nullable().default(null),
  category: z.string().default('general'),
  tags: z.array(z.string()).default([]),
  license: z.string().optional(),
  homepage: z.string().url().optional(),
  changelog: z.array(changelogEntrySchema).default([]),
  dependencies: z
    .object({
      skills: z.array(dependencyRefSchema).default([]),
      apps: z.array(dependencyRefSchema).default([]),
      agents: z.array(dependencyRefSchema).default([]),
      guidelines: z.array(dependencyRefSchema).default([]),
    })
    .default({ skills: [], apps: [], agents: [], guidelines: [] }),
  engines: z.object({ hive: semverRangeSchema.optional() }).default({}),
  sha256: sha256Schema.optional(),
};

export const agentManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('agent'),
  agent: z.object({
    role: z.string(),
    persona: z.string().default(''),
    /** inline instructions or a file in the version dir (e.g. "AGENT.md") */
    instructions: z.string().optional(),
    instructionsFile: itemPathSchema.optional(),
    model: z.string().default('sonnet'),
    provider: z.string().default('claude'),
    permissions: z.enum(['read_only', 'ask_first', 'full']).default('ask_first'),
    skills: z.array(slugSchema).default([]),
    apps: z.array(slugSchema).default([]),
    avatar: z.string().nullable().default(null),
  }),
});

export const skillManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('skill'),
  skill: z.object({ entry: itemPathSchema.default('SKILL.md') }).default({ entry: 'SKILL.md' }),
});

export const appManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('app'),
  app: z.object({
    entry: itemPathSchema.default('index.ts'),
    /**
     * PLQ-637 (D86): an integration built into the Hive5 server (e.g. `tailscale`): a listing in
     * `catalog/apps/` without plugin code. Installing it turns the server's integration on for the
     * org; the owning server module checks the installation.
     */
    builtin: z.boolean().default(false),
    settings: z.array(settingsFieldSchema).default([]),
    /** webhook events the app can emit, e.g. "pull_request.opened" */
    webhooks: z.array(z.string()).default([]),
    /** tool names exposed to agents */
    tools: z.array(z.string()).default([]),
    /** workflow action names, e.g. "github.comment" */
    actions: z.array(z.string()).default([]),
  }),
});

export const workflowManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('workflow'),
  workflow: z.object({ entry: itemPathSchema.default('workflow.json') }).default({ entry: 'workflow.json' }),
});

export const automationManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('automation'),
  automation: z.object({ entry: itemPathSchema.default('automation.json') }).default({ entry: 'automation.json' }),
});

export const guidelineManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('guideline'),
  guideline: z
    .object({
      entry: itemPathSchema.default('GUIDELINE.md'),
      /** languages / areas, e.g. ["typescript"] */
      appliesTo: z.array(z.string()).default([]),
    })
    .default({ entry: 'GUIDELINE.md', appliesTo: [] }),
});

export const providerManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal('provider'),
  provider: z.object({
    entry: itemPathSchema.default('index.ts'),
    models: z.array(z.object({ id: z.string(), label: z.string() })).default([]),
    login: z.enum(['cli_code', 'device_code', 'api_key', 'oauth', 'none']).default('cli_code'),
    status: z.enum(['stable', 'experimental', 'coming_soon']).default('stable'),
    /** PLQ-433: sessions can plan first (`ProviderSessionOptions.planMode`, `submitPlan`) */
    planMode: z.boolean().default(false),
  }),
});

/**
 * v3 (PLAN §15.1 p.10): channel template in catalog/channel-templates/<slug>/<version>/manifest.json
 * (+ CANVAS.md when `channelTemplate.canvas.entry` is set).
 */
export const channelTemplateManifestSchema = z.object({
  ...baseManifest,
  kind: z.literal(CHANNEL_TEMPLATE_KIND),
  channelTemplate: channelTemplateSpecSchema,
});

export const manifestSchema = z.discriminatedUnion('kind', [
  agentManifestSchema,
  skillManifestSchema,
  appManifestSchema,
  workflowManifestSchema,
  automationManifestSchema,
  guidelineManifestSchema,
  providerManifestSchema,
  channelTemplateManifestSchema,
]);

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestInput = z.input<typeof manifestSchema>;
export type AgentManifest = z.infer<typeof agentManifestSchema>;
export type SkillManifest = z.infer<typeof skillManifestSchema>;
export type AppManifest = z.infer<typeof appManifestSchema>;
export type WorkflowManifest = z.infer<typeof workflowManifestSchema>;
export type AutomationManifest = z.infer<typeof automationManifestSchema>;
export type GuidelineManifest = z.infer<typeof guidelineManifestSchema>;
export type ProviderManifest = z.infer<typeof providerManifestSchema>;
export type ChannelTemplateManifest = z.infer<typeof channelTemplateManifestSchema>;
export type ManifestOf<K extends Manifest['kind']> = Extract<Manifest, { kind: K }>;

// Compile-time check that every marketplace kind has a manifest schema.
type _AllKindsCovered = (typeof MARKETPLACE_KINDS)[number] extends Manifest['kind'] ? true : never;
const _allKindsCovered: _AllKindsCovered = true;
void _allKindsCovered;

export function parseManifest(input: unknown): Manifest {
  return manifestSchema.parse(input);
}

export function safeParseManifest(input: unknown) {
  return manifestSchema.safeParse(input);
}

/** Parse "slug@^1.0.0" → { slug, range } (range defaults to "*"). */
export function parseDependencyRef(ref: string): { slug: string; range: string } {
  const [slug = '', range = '*'] = ref.split('@');
  return { slug, range };
}

/** Pick the highest version satisfying the range (or null). */
export function resolveVersion(versions: string[], range = '*'): string | null {
  return semver.maxSatisfying(versions, range);
}

/** True when `candidate` is a newer version than `installed`. */
export function isUpdate(installed: string, candidate: string): boolean {
  return semver.gt(candidate, installed);
}
