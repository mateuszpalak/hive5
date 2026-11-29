import { z } from 'zod';
import type { JsonObject, WorkflowGraph } from '@hive/contracts';
import { dependencyRefSchema, SLUG_RE } from '@hive/plugin-sdk';

/**
 * Content formats of catalog items (documented in catalog/workflows/README.md and
 * catalog/automations/README.md). Validated when the catalog is loaded and when users save
 * their own items, so other modules can rely on the shape.
 */

// ---------------------------------------------------------------------------------------------
// workflow.json
// ---------------------------------------------------------------------------------------------

export const WORKFLOW_NODE_TYPES = ['start', 'end', 'agent', 'approval', 'condition', 'action', 'human_task'] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

const position = z.object({ x: z.number(), y: z.number() });
const label = z.string().trim().min(1).max(120);
const approvers = z.union([z.enum(['project_admins', 'org_admins', 'task_assignee', 'workflow_starter']), z.array(z.string().min(1)).min(1)]);
const assignee = z.union([z.enum(['task_assignee', 'workflow_starter', 'project_admins']), z.string().min(1)]);

const nodeData = {
  start: z.object({
    label,
    /** inputs expected in the run context (`{{inputs.<key>}}`) */
    inputs: z.array(z.object({ key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), label: z.string(), required: z.boolean().default(false) })).default([]),
  }),
  end: z.object({ label, outcome: z.enum(['succeeded', 'failed', 'cancelled']).default('succeeded') }),
  agent: z.object({
    label,
    agentSlug: z.string().regex(SLUG_RE),
    instruction: z.string().min(1),
    /** knowledge artifact the agent's result is saved as (`{{artifacts.<key>}}`) */
    artifact: z.object({ key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), type: z.enum(['note', 'prd', 'adr', 'acceptance_criteria', 'artifact']).default('artifact'), title: z.string() }).optional(),
    /** run inside the task's git worktree */
    workspace: z.enum(['none', 'task_worktree']).default('none'),
    timeoutMinutes: z
      .number()
      .int()
      .positive()
      .max(24 * 60)
      .optional(),
  }),
  approval: z.object({
    label,
    approvers,
    /** how many approvals are needed (default 1) */
    minApprovals: z.number().int().positive().default(1),
    criteria: z.string().min(1),
    requiredArtifacts: z.array(z.string()).default([]),
  }),
  condition: z.object({ label, expression: z.string().min(1) }),
  action: z.object({
    label,
    /** "<app>.<action>", e.g. github.comment */
    action: z.string().regex(/^[a-z0-9-]+\.[a-zA-Z0-9_.-]+$/, 'akcja w formacie aplikacja.akcja'),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  human_task: z.object({ label, assignee, instruction: z.string().min(1) }),
} satisfies Record<WorkflowNodeType, z.ZodType>;

const nodeSchema = z.discriminatedUnion('type', [
  z.object({ id: z.string().min(1), type: z.literal('start'), position, data: nodeData.start }),
  z.object({ id: z.string().min(1), type: z.literal('end'), position, data: nodeData.end }),
  z.object({ id: z.string().min(1), type: z.literal('agent'), position, data: nodeData.agent }),
  z.object({ id: z.string().min(1), type: z.literal('approval'), position, data: nodeData.approval }),
  z.object({ id: z.string().min(1), type: z.literal('condition'), position, data: nodeData.condition }),
  z.object({ id: z.string().min(1), type: z.literal('action'), position, data: nodeData.action }),
  z.object({ id: z.string().min(1), type: z.literal('human_task'), position, data: nodeData.human_task }),
]);

const edgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  /**
   * - leaving a `condition` node: "true" | "false"
   * - leaving an `approval` node: "approved" (default when omitted) | "rejected"
   * - otherwise: an expression over the run context, empty = always
   */
  condition: z.string().optional(),
  label: z.string().optional(),
});

export const workflowFileSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    nodes: z.array(nodeSchema).min(2),
    edges: z.array(edgeSchema),
  })
  .superRefine((g, ctx) => {
    const ids = new Set<string>();
    for (const n of g.nodes) {
      if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `Zduplikowany węzeł "${n.id}"`, path: ['nodes'] });
      ids.add(n.id);
    }
    const starts = g.nodes.filter((n) => n.type === 'start');
    if (starts.length !== 1) ctx.addIssue({ code: 'custom', message: 'Workflow musi mieć dokładnie jeden węzeł start', path: ['nodes'] });
    if (!g.nodes.some((n) => n.type === 'end')) ctx.addIssue({ code: 'custom', message: 'Workflow musi mieć co najmniej jeden węzeł end', path: ['nodes'] });
    const edgeIds = new Set<string>();
    const types = new Map(g.nodes.map((n) => [n.id, n.type]));
    for (const e of g.edges) {
      if (edgeIds.has(e.id)) ctx.addIssue({ code: 'custom', message: `Zduplikowana krawędź "${e.id}"`, path: ['edges'] });
      edgeIds.add(e.id);
      if (!ids.has(e.source) || !ids.has(e.target)) {
        ctx.addIssue({ code: 'custom', message: `Krawędź "${e.id}" wskazuje na nieistniejący węzeł`, path: ['edges'] });
        continue;
      }
      const sourceType = types.get(e.source);
      if (sourceType === 'end') ctx.addIssue({ code: 'custom', message: `Krawędź "${e.id}" wychodzi z węzła end`, path: ['edges'] });
      if (sourceType === 'condition' && e.condition !== 'true' && e.condition !== 'false') {
        ctx.addIssue({ code: 'custom', message: `Krawędź "${e.id}" z węzła warunku musi mieć condition "true" albo "false"`, path: ['edges'] });
      }
      if (sourceType === 'approval' && e.condition !== undefined && e.condition !== 'approved' && e.condition !== 'rejected') {
        ctx.addIssue({ code: 'custom', message: `Krawędź "${e.id}" z bramki musi mieć condition "approved" albo "rejected"`, path: ['edges'] });
      }
    }
    // every node reachable from start
    const start = starts[0];
    if (start) {
      const seen = new Set([start.id]);
      const queue = [start.id];
      while (queue.length) {
        const id = queue.shift()!;
        for (const e of g.edges)
          if (e.source === id && !seen.has(e.target)) {
            seen.add(e.target);
            queue.push(e.target);
          }
      }
      for (const n of g.nodes) if (!seen.has(n.id)) ctx.addIssue({ code: 'custom', message: `Węzeł "${n.id}" jest nieosiągalny ze startu`, path: ['nodes'] });
    }
    for (const n of g.nodes) {
      if (n.type !== 'end' && !g.edges.some((e) => e.source === n.id)) {
        ctx.addIssue({ code: 'custom', message: `Węzeł "${n.id}" nie ma krawędzi wyjściowej`, path: ['nodes'] });
      }
    }
  });

export type WorkflowFile = z.infer<typeof workflowFileSchema>;
export type WorkflowFileNode = WorkflowFile['nodes'][number];

/** Convert the catalog format (React Flow style: type/data) into the contracts `WorkflowGraph` (kind/label/config). */
export function toWorkflowGraph(file: WorkflowFile): WorkflowGraph {
  return {
    nodes: file.nodes.map((n) => {
      const { label: nodeLabel, ...config } = n.data as { label: string } & Record<string, unknown>;
      return { id: n.id, kind: n.type, label: nodeLabel, position: n.position, config: config as JsonObject };
    }),
    edges: file.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.condition !== undefined ? { condition: e.condition } : {}),
      ...(e.label !== undefined ? { label: e.label } : {}),
    })),
  };
}

/** Agent slugs referenced by agent nodes (used to check dependencies). */
export function workflowAgentSlugs(file: WorkflowFile): string[] {
  return [...new Set(file.nodes.flatMap((n) => (n.type === 'agent' ? [n.data.agentSlug] : [])))];
}

/** App slugs referenced by action nodes ("github.comment" → github). */
export function workflowAppSlugs(file: WorkflowFile): string[] {
  return [...new Set(file.nodes.flatMap((n) => (n.type === 'action' ? [n.data.action.split('.')[0]!] : [])))];
}

// ---------------------------------------------------------------------------------------------
// automation.json
// ---------------------------------------------------------------------------------------------

const filterSchema = z.record(z.string(), z.unknown());

export const automationTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule'), cron: z.string().min(9), timezone: z.string().default('Europe/Warsaw') }),
  z.object({ kind: z.literal('webhook'), source: z.string().regex(SLUG_RE), event: z.string().min(1), filter: filterSchema.optional() }),
  z.object({ kind: z.literal('event'), event: z.string().min(1), filter: filterSchema.optional() }),
]);

const actionId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
  .optional();

export const automationActionSchema = z.discriminatedUnion('kind', [
  z.object({
    id: actionId,
    kind: z.literal('run_agent'),
    agentSlug: z.string().regex(SLUG_RE),
    instruction: z.string().min(1),
    /** where the agent's answer is posted ("{{settings.channelId}}") */
    replyTo: z.object({ channelId: z.string() }).optional(),
    /** a result starting with this marker counts as "no changes" — nothing is posted */
    noChangesMarker: z.string().optional(),
  }),
  z.object({ id: actionId, kind: z.literal('run_workflow'), workflowSlug: z.string().regex(SLUG_RE), context: z.record(z.string(), z.unknown()).default({}) }),
  z.object({
    id: actionId,
    kind: z.literal('create_task'),
    projectId: z.string(),
    title: z.string().min(1),
    description: z.string().default(''),
    priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).default('none'),
    labels: z.array(z.string()).default([]),
    assignee: z.object({ kind: z.enum(['user', 'agent']), slugOrId: z.string() }).optional(),
    /** dedupe key: an open task with the same key is reused instead of creating a new one */
    dedupeKey: z.string().optional(),
  }),
  z.object({ id: actionId, kind: z.literal('post_message'), channelId: z.string(), body: z.string().min(1) }),
]);

export const automationSettingSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  label: z.string(),
  type: z.enum(['project', 'channel', 'string', 'number', 'boolean']),
  required: z.boolean().default(false),
  help: z.string().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export const automationFileSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    trigger: automationTriggerSchema,
    actions: z.array(automationActionSchema).min(1),
    /** values the user provides when enabling (`{{settings.<key>}}`) */
    settings: z.array(automationSettingSchema).default([]),
  })
  .superRefine((a, ctx) => {
    const ids = a.actions.flatMap((x) => (x.id ? [x.id] : []));
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Zduplikowane id akcji', path: ['actions'] });
    const keys = new Set(a.settings.map((s) => s.key));
    const text = JSON.stringify(a.actions);
    for (const m of text.matchAll(/\{\{\s*settings\.([a-zA-Z0-9_]+)/g)) {
      if (!keys.has(m[1]!)) ctx.addIssue({ code: 'custom', message: `Nieznane ustawienie "settings.${m[1]}"`, path: ['settings'] });
    }
  });

export type AutomationFile = z.infer<typeof automationFileSchema>;

export function automationRefs(file: AutomationFile): { agents: string[]; workflows: string[]; apps: string[] } {
  const agents = new Set<string>();
  const workflows = new Set<string>();
  const apps = new Set<string>();
  for (const a of file.actions) {
    if (a.kind === 'run_agent') agents.add(a.agentSlug);
    if (a.kind === 'run_workflow') workflows.add(a.workflowSlug);
  }
  if (file.trigger.kind === 'webhook') apps.add(file.trigger.source);
  return { agents: [...agents], workflows: [...workflows], apps: [...apps] };
}

// ---------------------------------------------------------------------------------------------
// Extra dependency kinds not (yet) in the plugin-sdk manifest schema
// ---------------------------------------------------------------------------------------------

/** `dependencies.workflows` (automation → workflow); read from the raw manifest JSON. */
export const extraDependenciesSchema = z
  .object({
    dependencies: z
      .object({ workflows: z.array(dependencyRefSchema).default([]) })
      .partial()
      .default({}),
  })
  .partial();

export function extraWorkflowDeps(raw: unknown): string[] {
  const parsed = extraDependenciesSchema.safeParse(raw);
  return parsed.success ? (parsed.data.dependencies?.workflows ?? []) : [];
}

// ---------------------------------------------------------------------------------------------
// SKILL.md (Agent Skills format): YAML frontmatter with name + description, then markdown body
// ---------------------------------------------------------------------------------------------

export interface SkillDocument {
  /** frontmatter key/values in order (simple `key: value` lines) */
  frontmatter: [string, string][];
  body: string;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

function unquote(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    const inner = t.slice(1, -1);
    return t.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  return t;
}

export function parseFrontmatterDoc(text: string): SkillDocument {
  const m = FRONTMATTER_RE.exec(text);
  if (!m) return { frontmatter: [], body: text };
  const frontmatter: [string, string][] = [];
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) frontmatter.push([kv[1]!, unquote(kv[2]!)]);
  }
  return { frontmatter, body: text.slice(m[0].length).replace(/^\r?\n/, '') };
}

function yamlValue(v: string): string {
  return /^[\w .,()/-]*$/.test(v) && !/^\s|\s$/.test(v) && v !== '' ? v : JSON.stringify(v);
}

export function composeFrontmatterDoc(doc: SkillDocument): string {
  if (doc.frontmatter.length === 0) return doc.body;
  const head = doc.frontmatter.map(([k, v]) => `${k}: ${yamlValue(v.replace(/\r?\n/g, ' '))}`).join('\n');
  return `---\n${head}\n---\n\n${doc.body.replace(/^\s+/, '')}`;
}

export const skillFrontmatterSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'name: małe litery, cyfry i myślniki (max 64)'),
  description: z.string().min(1).max(1024),
});

/** Validate a SKILL.md: frontmatter `name` must equal the slug, `description` is required. */
export function validateSkillMd(text: string, slug: string): { ok: true; doc: SkillDocument } | { ok: false; error: string } {
  const doc = parseFrontmatterDoc(text);
  const fm = Object.fromEntries(doc.frontmatter);
  const parsed = skillFrontmatterSchema.safeParse(fm);
  if (!parsed.success) return { ok: false, error: `SKILL.md: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}` };
  if (parsed.data.name !== slug) return { ok: false, error: `SKILL.md: name "${parsed.data.name}" musi być równe slugowi "${slug}"` };
  if (!doc.body.trim()) return { ok: false, error: 'SKILL.md: treść skilla jest pusta' };
  return { ok: true, doc };
}

/** Build SKILL.md from slug/description + body, keeping extra frontmatter keys (e.g. allowed-tools). */
export function buildSkillMd(slug: string, description: string, body: string, extra: [string, string][] = []): string {
  const rest = extra.filter(([k]) => k !== 'name' && k !== 'description');
  return composeFrontmatterDoc({ frontmatter: [['name', slug], ['description', description], ...rest], body });
}
