import { CalendarClock, CircleDot, Flag, GitBranch, Hand, Play, ShieldCheck, Webhook, Wrench, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, Card, Markdown, cn } from '@/ui';
import { CHANNEL_TEMPLATE_TYPE_LABELS, channelTemplateSpecSchema } from '@hive/contracts';
import { KIND_META } from './lib';
import { ttlLabel } from './templates/NewChannelFromTemplate';
import type { CatalogItemDetail } from './types';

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

interface WfNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: Record<string, unknown> & { label: string };
}
interface WfEdge {
  id: string;
  source: string;
  target: string;
  condition?: string;
  label?: string;
}

const NODE_META: Record<string, { label: string; icon: ReactNode; tone: string }> = {
  start: { label: 'Start', icon: <Play />, tone: 'text-success' },
  end: { label: 'Koniec', icon: <Flag />, tone: 'text-muted' },
  agent: { label: 'Agent', icon: <CircleDot />, tone: 'text-info' },
  approval: { label: 'Bramka', icon: <ShieldCheck />, tone: 'text-warning' },
  condition: { label: 'Warunek', icon: <GitBranch />, tone: 'text-muted' },
  action: { label: 'Akcja', icon: <Wrench />, tone: 'text-info' },
  human_task: { label: 'Zadanie dla człowieka', icon: <Hand />, tone: 'text-accent' },
};

const APPROVERS: Record<string, string> = {
  project_admins: 'administratorzy projektu',
  org_admins: 'administratorzy organizacji',
  task_assignee: 'osoba przypisana do zadania',
  workflow_starter: 'osoba, która uruchomiła workflow',
};

export function WorkflowSteps({ json }: { json: string }) {
  let graph: { nodes: WfNode[]; edges: WfEdge[] };
  try {
    graph = JSON.parse(json) as { nodes: WfNode[]; edges: WfEdge[] };
  } catch {
    return <p className="text-sm text-danger">Niepoprawny workflow.json</p>;
  }
  const nodes = [...graph.nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  const label = (id: string) => graph.nodes.find((n) => n.id === id)?.data.label ?? id;
  return (
    <ol className="relative space-y-2 border-l border-border pl-5">
      {nodes.map((n) => {
        const meta = NODE_META[n.type] ?? NODE_META['action']!;
        const branches = graph.edges.filter((e) => e.source === n.id && e.condition && e.condition !== 'approved' && e.condition !== 'true');
        return (
          <li key={n.id} className="relative">
            <span className={cn('absolute top-2.5 -left-[27px] grid size-3.5 place-items-center rounded-full bg-surface [&>svg]:size-3.5', meta.tone)}>{meta.icon}</span>
            <div className="rounded-lg border border-border bg-surface px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{n.data.label}</span>
                <Badge>{meta.label}</Badge>
                {typeof n.data['agentSlug'] === 'string' && <Badge tone="info">{n.data['agentSlug']}</Badge>}
                {typeof n.data['action'] === 'string' && <Badge tone="info">{n.data['action']}</Badge>}
              </div>
              {n.type === 'approval' && (
                <p className="mt-1 text-sm text-muted">
                  Zatwierdza: {typeof n.data['approvers'] === 'string' ? (APPROVERS[n.data['approvers']] ?? n.data['approvers']) : 'wskazane osoby'}. {String(n.data['criteria'] ?? '')}
                </p>
              )}
              {n.type === 'condition' && <code className="mt-1 block font-mono text-xs text-muted">{String(n.data['expression'] ?? '')}</code>}
              {n.type === 'human_task' && <p className="mt-1 text-sm text-muted">{String(n.data['instruction'] ?? '')}</p>}
              {branches.length > 0 && (
                <p className="mt-1 text-xs text-subtle">
                  {branches.map((b) => `${b.condition === 'rejected' ? 'odrzucenie' : b.label ?? b.condition} → ${label(b.target)}`).join(' · ')}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const TRIGGER_ICON = { schedule: <CalendarClock />, webhook: <Webhook />, event: <Zap /> };
const ACTION_LABEL: Record<string, string> = {
  run_agent: 'Uruchom agenta',
  run_workflow: 'Uruchom workflow',
  create_task: 'Utwórz zadanie',
  post_message: 'Wyślij wiadomość',
};

export function AutomationSummary({ json }: { json: string }) {
  let a: { trigger: Record<string, unknown> & { kind: 'schedule' | 'webhook' | 'event' }; actions: (Record<string, unknown> & { kind: string })[]; settings?: { key: string; label: string; required?: boolean }[] };
  try {
    a = JSON.parse(json) as typeof a;
  } catch {
    return <p className="text-sm text-danger">Niepoprawny automation.json</p>;
  }
  const t = a.trigger;
  const triggerText =
    t.kind === 'schedule' ? `Harmonogram: ${String(t['cron'])} (${String(t['timezone'] ?? 'Europe/Warsaw')})` : t.kind === 'webhook' ? `Webhook ${String(t['source'])}: ${String(t['event'])}` : `Zdarzenie: ${String(t['event'])}`;
  return (
    <div className="space-y-3">
      <Card className="flex items-center gap-3 p-3 [&>svg]:size-5 [&>svg]:text-accent">
        {TRIGGER_ICON[t.kind]}
        <div>
          <p className="text-xs font-semibold text-muted uppercase">Wyzwalacz</p>
          <p className="text-sm">{triggerText}</p>
        </div>
      </Card>
      <ol className="space-y-2">
        {a.actions.map((act, i) => (
          <li key={i} className="rounded-lg border border-border bg-surface px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {i + 1}. {ACTION_LABEL[act.kind] ?? act.kind}
              </span>
              {typeof act['agentSlug'] === 'string' && <Badge tone="info">{act['agentSlug']}</Badge>}
              {typeof act['workflowSlug'] === 'string' && <Badge tone="info">{act['workflowSlug']}</Badge>}
            </div>
            {typeof act['title'] === 'string' && <p className="mt-1 text-sm text-muted">{act['title']}</p>}
            {typeof act['instruction'] === 'string' && <p className="mt-1 line-clamp-3 text-sm text-muted">{act['instruction']}</p>}
          </li>
        ))}
      </ol>
      {a.settings && a.settings.length > 0 && (
        <p className="text-xs text-muted">Przy włączaniu podasz: {a.settings.map((s) => `${s.label}${s.required ? ' *' : ''}`).join(', ')}.</p>
      )}
    </div>
  );
}

function AppSummary({ item }: { item: CatalogItemDetail }) {
  const section = (item.manifest['app'] ?? item.manifest['provider'] ?? {}) as { tools?: string[]; actions?: string[]; webhooks?: string[]; models?: { id: string; label: string }[]; status?: string };
  const list = (title: string, values: string[] | undefined) =>
    values && values.length > 0 ? (
      <div>
        <p className="mb-1 text-xs font-semibold text-muted uppercase">{title}</p>
        <div className="flex flex-wrap gap-1.5">
          {values.map((v) => (
            <Badge key={v} className="font-mono">
              {v}
            </Badge>
          ))}
        </div>
      </div>
    ) : null;
  return (
    <div className="space-y-3">
      {list('Narzędzia dla agentów', section.tools)}
      {list('Akcje workflow', section.actions)}
      {list('Webhooki', section.webhooks)}
      {list('Modele', section.models?.map((m) => m.label))}
      {item.codeAvailable === false && item.installable && <p className="text-sm text-warning">Kod tej aplikacji nie jest jeszcze dostępny na serwerze.</p>}
    </div>
  );
}

function AgentSummary({ item }: { item: CatalogItemDetail }) {
  const a = (item.manifest['agent'] ?? {}) as { role?: string; persona?: string; model?: string; permissions?: string };
  const PERM: Record<string, string> = { read_only: 'tylko odczyt', ask_first: 'pyta przed zmianami', full: 'pełne' };
  return (
    <dl className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface-2/50 p-3 text-sm sm:grid-cols-3">
      <div>
        <dt className="text-xs text-muted">Rola</dt>
        <dd>{a.role}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted">Model</dt>
        <dd>{a.model}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted">Uprawnienia</dt>
        <dd>{PERM[a.permissions ?? ''] ?? a.permissions}</dd>
      </div>
      {a.persona && (
        <div className="sm:col-span-3">
          <dt className="text-xs text-muted">Cechy</dt>
          <dd>{a.persona}</dd>
        </div>
      )}
    </dl>
  );
}

/** Summary of a channel template: what the channel gets (type, TTL, agents, pins, variables). */
export function ChannelTemplateSummary({ item }: { item: CatalogItemDetail }) {
  const parsed = channelTemplateSpecSchema.safeParse(item.manifest['channelTemplate']);
  if (!parsed.success) return null;
  const t = parsed.data;
  const row = (label: string, value: ReactNode) => (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <dl className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface-2/50 p-3 text-sm sm:grid-cols-3">
      {row('Typ', CHANNEL_TEMPLATE_TYPE_LABELS[t.type])}
      {row('Widoczność', t.visibility === 'private' ? 'prywatny' : 'publiczny')}
      {row('Czas życia', ttlLabel(t.ttlDays))}
      {row('Nazwa kanału', <code className="font-mono text-xs">{t.namePattern}</code>)}
      {row('Agenci', t.agents.length ? t.agents.join(', ') : '—')}
      {row('Przypięte', [...t.workflows, ...t.automations].join(', ') || '—')}
      {t.variables.length > 0 && (
        <div className="sm:col-span-3">
          <dt className="text-xs text-muted">Pola formularza</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {t.variables.map((v) => (
              <Badge key={v.key} title={v.help}>
                {v.label}
                {v.required ? ' *' : ''}
              </Badge>
            ))}
          </dd>
        </div>
      )}
    </dl>
  );
}

/** "Opis" tab of the detail page. */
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
        <div className="space-y-4">
          <AppSummary item={item} />
          {content && <Markdown>{content}</Markdown>}
        </div>
      );
    case 'agent':
      return (
        <div className="space-y-4">
          <AgentSummary item={item} />
          {content && <Markdown>{content}</Markdown>}
        </div>
      );
    case 'channel-template':
      return (
        <div className="space-y-4">
          <ChannelTemplateSummary item={item} />
          {content && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">Dokument startowy</h3>
              <p className="mb-2 text-xs text-muted">Zmienne w {'{{nawiasach}}'} zostaną wypełnione przy tworzeniu kanału.</p>
              <div className="rounded-xl border border-border bg-surface p-4">
                <Markdown>{content}</Markdown>
              </div>
            </section>
          )}
        </div>
      );
    case 'skill': {
      const { meta, body } = stripFrontmatter(content ?? '');
      return (
        <div className="space-y-4">
          {meta['description'] && (
            <div className="rounded-xl border border-accent/30 bg-accent-soft/40 p-3 text-sm">
              <p className="text-xs font-semibold text-muted uppercase">Kiedy agent używa tego skilla</p>
              <p className="mt-1">{meta['description']}</p>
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
