import { Bot, CalendarClock, CircleDot, Flag, GitBranch, Hand, ListTodo, MessageSquare, Play, ShieldCheck, TriangleAlert, Webhook, Wrench, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { Badge, ListSection, Markdown, cn } from '@/ui';
import { channelTemplateSpecSchema } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { KIND_META, TEMPLATE_TYPE_LABEL } from './lib';
import { ttlLabel } from './templates/NewChannelFromTemplate';
import type { CatalogItemDetail } from './types';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

/** Strip YAML frontmatter from SKILL.md. */
export function stripFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]!] = kv[2]!.replace(/^"(.*)"$/, '$1');
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Parse catalog JSON shown in the Marketplace; invalid JSON or an unexpected shape is `null`. */
export function parseCatalogJson<S extends z.ZodType>(text: string, schema: S): z.output<S> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** The part of a catalog `workflow.json` the step list shows. */
const workflowPreviewSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      position: z.object({ x: z.number(), y: z.number() }),
      data: z.looseObject({ label: z.string() }),
    }),
  ),
  edges: z.array(z.object({ source: z.string(), target: z.string(), condition: z.string().optional(), label: z.string().optional() })),
});

/** The part of a catalog `automation.json` the summary shows. */
const automationPreviewSchema = z.object({
  trigger: z.looseObject({ kind: z.string() }),
  actions: z.array(z.looseObject({ kind: z.string() })),
  settings: z.array(z.object({ key: z.string(), label: z.string().optional(), required: z.boolean().optional() })).optional(),
});

/** The tool lists of an app / provider manifest section; a list of the wrong shape is left out. */
const appSectionSchema = z.object({
  tools: z.array(z.string()).optional().catch(undefined),
  actions: z.array(z.string()).optional().catch(undefined),
  webhooks: z.array(z.string()).optional().catch(undefined),
  models: z
    .array(z.object({ id: z.string(), label: z.string() }))
    .optional()
    .catch(undefined),
});

/** The agent manifest fields the summary shows; a field of the wrong type is left out. */
const agentSectionSchema = z.object({
  role: z.string().optional().catch(undefined),
  persona: z.string().optional().catch(undefined),
  model: z.string().optional().catch(undefined),
  permissions: z.string().optional().catch(undefined),
});

function nodeMeta(kind: string, icon: ReactNode, tone: string): { readonly label: string; readonly icon: ReactNode; readonly tone: string } {
  return {
    get label() {
      return tr(`node.${kind as 'start'}`);
    },
    icon,
    tone,
  };
}

const NODE_META: Record<string, { readonly label: string; readonly icon: ReactNode; readonly tone: string }> = {
  start: nodeMeta('start', <Play />, 'text-success'),
  end: nodeMeta('end', <Flag />, 'text-muted'),
  agent: nodeMeta('agent', <CircleDot />, 'text-info'),
  approval: nodeMeta('approval', <ShieldCheck />, 'text-warning'),
  condition: nodeMeta('condition', <GitBranch />, 'text-muted'),
  action: nodeMeta('action', <Wrench />, 'text-info'),
  human_task: nodeMeta('human_task', <Hand />, 'text-accent'),
};

const APPROVERS: Readonly<Record<string, string>> = lazyRecord(['project_admins', 'org_admins', 'task_assignee', 'workflow_starter'] as const, (k) => tr(`approvers.${k}`));

/** a grouped list of facts (D69): one faint well, rows split by hairlines, the term muted on the left */
function Details({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill text-sm">{children}</dl>;
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
      <dt className="w-40 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 flex-1 break-words text-fg">{children}</dd>
    </div>
  );
}

/** one row of a step / action list: a 32 px icon slot (like `ListRow`), then the text */
const STEP_ROW = 'flex gap-3 px-4 py-2.5';
const STEP_ICON = 'grid size-8 shrink-0 place-items-center [&>svg]:size-4';

export function WorkflowSteps({ json }: { json: string }) {
  const graph = parseCatalogJson(json, workflowPreviewSchema);
  if (!graph) return <p className="text-sm text-danger">{tr('invalidWorkflowJson')}</p>;
  const nodes = [...graph.nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.data.label ?? id;
  return (
    // the steps are one grouped list (D69, like a run's steps): the kind's icon in its colour, the kind as a chip
    <ol data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
      {nodes.map((n) => {
        const meta = NODE_META[n.type] ?? NODE_META['action']!;
        const branches = graph.edges.filter((e) => e.source === n.id && e.condition && e.condition !== 'approved' && e.condition !== 'true');
        return (
          <li key={n.id} className={STEP_ROW}>
            <span aria-hidden className={cn(STEP_ICON, meta.tone)}>
              {meta.icon}
            </span>
            <div className="min-w-0 flex-1 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{n.data.label}</span>
                <Badge>{meta.label}</Badge>
                {typeof n.data['agentSlug'] === 'string' && <Badge>{n.data['agentSlug']}</Badge>}
                {typeof n.data['action'] === 'string' && <Badge>{n.data['action']}</Badge>}
              </div>
              {n.type === 'approval' && (
                <p className="mt-1 text-sm text-muted">
                  {tr('approves', { who: typeof n.data['approvers'] === 'string' ? (APPROVERS[n.data['approvers']] ?? n.data['approvers']) : tr('approvers.selected') })}{' '}
                  {String(n.data['criteria'] ?? '')}
                </p>
              )}
              {n.type === 'condition' && <code className="mt-1 block font-mono text-xs text-muted">{String(n.data['expression'] ?? '')}</code>}
              {n.type === 'human_task' && <p className="mt-1 text-sm text-muted">{String(n.data['instruction'] ?? '')}</p>}
              {branches.length > 0 && (
                <p className="mt-1 text-xs text-subtle">{branches.map((b) => `${b.condition === 'rejected' ? tr('rejection') : (b.label ?? b.condition)} → ${label(b.target)}`).join(' · ')}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const TRIGGER_ICON: Readonly<Record<string, ReactNode>> = { schedule: <CalendarClock />, webhook: <Webhook />, event: <Zap /> };
const ACTION_ICON: Readonly<Record<string, ReactNode>> = { run_agent: <Bot />, run_workflow: <GitBranch />, create_task: <ListTodo />, post_message: <MessageSquare /> };
const ACTION_LABEL: Readonly<Record<string, string>> = lazyRecord(['run_agent', 'run_workflow', 'create_task', 'post_message'] as const, (k) => tr(`actionKind.${k}`));

export function AutomationSummary({ json }: { json: string }) {
  const a = parseCatalogJson(json, automationPreviewSchema);
  if (!a) return <p className="text-sm text-danger">{tr('invalidAutomationJson')}</p>;
  const t = a.trigger;
  const triggerText =
    t.kind === 'schedule'
      ? tr('schedule', { cron: String(t['cron']), timezone: String(t['timezone'] ?? 'Europe/Warsaw') })
      : t.kind === 'webhook'
        ? `Webhook ${String(t['source'])}: ${String(t['event'])}`
        : tr('event', { event: String(t['event']) });
  return (
    // the trigger, then the actions, as one grouped list (D69): no card around the trigger
    <div className="space-y-3">
      <ol data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
        <li className={cn(STEP_ROW, 'items-center')}>
          <span aria-hidden className={cn(STEP_ICON, 'text-muted')}>
            {TRIGGER_ICON[t.kind] ?? <Zap />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">{tr('trigger')}</p>
            <p className="text-sm font-medium">{triggerText}</p>
          </div>
        </li>
        {a.actions.map((act, i) => (
          <li key={i} className={STEP_ROW}>
            <span aria-hidden className={cn(STEP_ICON, 'text-muted')}>
              {ACTION_ICON[act.kind] ?? <Wrench />}
            </span>
            <div className="min-w-0 flex-1 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {i + 1}. {ACTION_LABEL[act.kind] ?? act.kind}
                </span>
                {typeof act['agentSlug'] === 'string' && <Badge>{act['agentSlug']}</Badge>}
                {typeof act['workflowSlug'] === 'string' && <Badge>{act['workflowSlug']}</Badge>}
              </div>
              {typeof act['title'] === 'string' && <p className="mt-1 text-sm text-muted">{act['title']}</p>}
              {typeof act['instruction'] === 'string' && <p className="mt-1 line-clamp-3 text-sm text-muted">{act['instruction']}</p>}
            </div>
          </li>
        ))}
      </ol>
      {a.settings && a.settings.length > 0 && (
        <p className="text-xs text-muted">{tr('youWillProvideWhenTurning', { value: a.settings.map((s) => `${s.label ?? s.key}${s.required ? ' *' : ''}`).join(', ') })}</p>
      )}
    </div>
  );
}

function AppSummary({ item }: { item: CatalogItemDetail }) {
  const parsed = appSectionSchema.safeParse(item.manifest['app'] ?? item.manifest['provider'] ?? {});
  const section = parsed.success ? parsed.data : {};
  const lists = [
    [tr('toolsForAgents'), section.tools],
    [tr('workflowActions'), section.actions],
    [tr('webhooks'), section.webhooks],
    [tr('models'), section.models?.map((m) => m.label)],
  ] as const;
  const shown = lists.filter((l): l is readonly [string, string[]] => !!l[1] && l[1].length > 0);
  return (
    <div className="space-y-3">
      {shown.length > 0 && (
        <Details>
          {shown.map(([title, values]) => (
            <Detail key={title} term={title}>
              <span className="flex flex-wrap gap-1.5">
                {values.map((v) => (
                  <Badge key={v} className="font-mono">
                    {v}
                  </Badge>
                ))}
              </span>
            </Detail>
          ))}
        </Details>
      )}
      {/* D15: a caution is text with its icon, not a coloured line */}
      {item.codeAvailable === false && item.installable && (
        <p className="flex items-start gap-2 text-sm text-muted">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {tr('theCodeOfThisApp')}
        </p>
      )}
    </div>
  );
}

function AgentSummary({ item }: { item: CatalogItemDetail }) {
  const parsed = agentSectionSchema.safeParse(item.manifest['agent'] ?? {});
  const a = parsed.success ? parsed.data : {};
  const PERM: Readonly<Record<string, string>> = lazyRecord(['read_only', 'ask_first', 'full'] as const, (k) => tr(`perm.${k}`));
  return (
    <Details>
      <Detail term={tr('role')}>{a.role}</Detail>
      <Detail term="Model">{a.model}</Detail>
      <Detail term={tr('permissions')}>{PERM[a.permissions ?? ''] ?? a.permissions}</Detail>
      {a.persona && <Detail term={tr('traits')}>{a.persona}</Detail>}
    </Details>
  );
}

/** Summary of a channel template: what the channel gets (type, TTL, agents, pins, variables). */
export function ChannelTemplateSummary({ item }: { item: CatalogItemDetail }) {
  const parsed = channelTemplateSpecSchema.safeParse(item.manifest['channelTemplate']);
  if (!parsed.success) return null;
  const t = parsed.data;
  return (
    <Details>
      <Detail term={tr('type')}>{TEMPLATE_TYPE_LABEL[t.type]}</Detail>
      <Detail term={tr('visibility')}>{t.visibility === 'private' ? tr('private') : tr('public')}</Detail>
      <Detail term={tr('lifetime')}>{ttlLabel(t.ttlDays)}</Detail>
      <Detail term={tr('channelName')}>
        <code className="font-mono text-xs">{t.namePattern}</code>
      </Detail>
      <Detail term={tr('agents')}>{t.agents.length ? t.agents.join(', ') : '–'}</Detail>
      <Detail term={tr('pinned')}>{[...t.workflows, ...t.automations].join(', ') || '–'}</Detail>
      {t.variables.length > 0 && (
        <Detail term={tr('formFields')}>
          <span className="flex flex-wrap gap-1">
            {t.variables.map((v) => (
              <Badge key={v.key} title={v.help}>
                {v.label}
                {v.required ? ' *' : ''}
              </Badge>
            ))}
          </span>
        </Detail>
      )}
    </Details>
  );
}

/** "Opis" tab of the detail page: the facts as grouped lists, the item's own text as prose under them. */
export function ContentView({ item }: { item: CatalogItemDetail }) {
  const content = item.content;
  switch (item.kind) {
    case 'workflow':
      return content ? <WorkflowSteps json={content} /> : null;
    case 'automation':
      return content ? <AutomationSummary json={content} /> : null;
    case 'app':
    case 'provider':
      return (
        <div className="space-y-6">
          <AppSummary item={item} />
          {content && <Markdown>{content}</Markdown>}
        </div>
      );
    case 'agent':
      return (
        <div className="space-y-6">
          <AgentSummary item={item} />
          {content && <Markdown>{content}</Markdown>}
        </div>
      );
    case 'channel-template':
      return (
        <div className="space-y-8">
          <ChannelTemplateSummary item={item} />
          {content && (
            <ListSection title={tr('startingDocument')} description={tr('canvasVariables', { example: `{{${tr('bracesWord')}}}` })}>
              <div className="rounded-xl bg-fill p-4">
                <Markdown>{content}</Markdown>
              </div>
            </ListSection>
          )}
        </div>
      );
    case 'skill': {
      const { meta, body } = stripFrontmatter(content ?? '');
      return (
        <div className="space-y-6">
          {meta['description'] && (
            // a quiet well (D69), not a honey-tinted box: honey stays for the brand
            <div className="rounded-xl bg-fill px-4 py-3 text-sm">
              <p className="text-xs text-muted">{tr('whenTheAgentUsesThis')}</p>
              <p className="mt-1 text-pretty">{meta['description']}</p>
            </div>
          )}
          <Markdown>{body}</Markdown>
        </div>
      );
    }
    default:
      return content ? <Markdown>{content}</Markdown> : <p className="text-sm text-muted">{KIND_META[item.kind].description}</p>;
  }
}
