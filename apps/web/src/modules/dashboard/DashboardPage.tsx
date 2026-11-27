import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  CheckCircle2,
  GitPullRequest,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  Laptop,
  Rocket,
  SlidersHorizontal,
  Users,
  Workflow,
  XCircle,
  Zap,
} from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardData, type DashboardDecision, type DashboardSettings, type DashboardWidgetId, type HiveEventType, type ProviderLimits } from '@hive/contracts';
import { api, LimitBar, useFeature, useSession, ws } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, Dialog, EmptyState, ILLUSTRATIONS, PageHeader, Select, Spinner, Switch, Tabs, toast } from '@/ui';
import { InboxView } from './InboxView';
import { actionRequest, DASHBOARD_EVENTS, DECISION_LABEL, decisionActions, moveWidget, resolveWidgets, type DecisionAction, type WidgetId } from './logic';
import { RemindersWidget, UsageWidget } from './V3Widgets';

type DashboardTab = 'overview' | 'inbox';
const TAB_KEY = 'hive.dashboard.tab';

/** `?tab=inbox` (links from reminders / notifications) wins over the remembered tab. */
function initialTab(): DashboardTab {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    if (fromUrl === 'inbox' || fromUrl === 'overview') return fromUrl;
    return localStorage.getItem(TAB_KEY) === 'inbox' ? 'inbox' : 'overview';
  } catch {
    return 'overview';
  }
}

const when = (iso: string) => {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return 'przed chwilą';
  if (mins < 60) return `${mins} min temu`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h temu`;
  return d.toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' });
};

function useDashboard(projectId: string | null) {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = useMemo(() => ['dashboard', org.id, projectId ?? ''] as const, [org.id, projectId]);
  const query = useQuery({ queryKey: key, queryFn: () => api.get<DashboardData>('/api/dashboard', { query: projectId ? { projectId } : {} }), refetchInterval: 120_000 });
  // live: any relevant WS event refreshes the dashboard (debounced — events come in bursts)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const refresh = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
      }, 600);
    };
    const offs = DASHBOARD_EVENTS.map((type) => ws.on(type as HiveEventType, refresh));
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, org.id]);
  return query;
}

/** Start page (PLAN §14): what needs me now, counters, my limits, recent activity. */
export function DashboardPage() {
  const { user, settings, updateSettings, projects } = useSession();
  const dash = (settings['dashboard'] ?? {}) as DashboardSettings;
  const projectId = dash.projectId ?? null;
  const widgets = resolveWidgets(dash);
  const q = useDashboard(projectId);
  const [customizing, setCustomizing] = useState(false);
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const [tabChoice, setTabChoice] = useState<DashboardTab>(initialTab);
  const tab: DashboardTab = inboxOn ? tabChoice : 'overview';
  const chooseTab = (t: DashboardTab) => {
    setTabChoice(t);
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {
      /* storage unavailable (private mode) */
    }
  };
  const data = q.data;

  const saveDash = (patch: Partial<DashboardSettings>) => void updateSettings({ dashboard: { ...dash, ...patch } }).catch((err: unknown) => toast.error('Nie udało się zapisać', { description: (err as Error).message }));

  const render = (id: WidgetId): ReactNode => {
    if (!data) return null;
    switch (id) {
      case 'reminders':
        return <RemindersWidget key={id} />;
      case 'usage':
        return <UsageWidget key={id} />;
      case 'decisions':
        return <DecisionsWidget key={id} decisions={data.decisions} />;
      case 'counters':
        return <CountersWidget key={id} data={data} />;
      case 'agents':
        return <AgentsWidget key={id} data={data} />;
      case 'limits':
        return <LimitsWidget key={id} limits={data.limits} team={data.teamLimits} />;
      case 'activity':
        return <ActivityWidget key={id} items={data.activity} />;
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<LayoutDashboard />}
        title={`Co teraz ważne, ${user.name.split(' ')[0] || user.email}`}
        description="Decyzje, które na Ciebie czekają, stan pracy zespołu i agentów."
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        {inboxOn && (
          <Tabs<DashboardTab>
            className="mx-auto mb-4 max-w-6xl"
            value={tab}
            onChange={chooseTab}
            items={[
              { id: 'overview', label: 'Pulpit', icon: <LayoutDashboard /> },
              { id: 'inbox', label: 'Skrzynka', icon: <Inbox /> },
            ]}
          />
        )}
        {tab === 'inbox' ? (
          <InboxView defaultProjectId={projectId} />
        ) : (
          <>
          <div className="mx-auto mb-4 flex max-w-6xl flex-wrap items-center justify-end gap-2">
            <Select aria-label="Projekt" className="w-full min-w-0 sm:w-56" value={projectId ?? ''} onChange={(e) => saveDash({ projectId: e.target.value || null })}>
              <option value="">Wszystkie projekty</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="ghost" icon={<SlidersHorizontal className="size-4" />} onClick={() => setCustomizing(true)}>
              Dostosuj
            </Button>
          </div>
          {q.isLoading ? (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          ) : q.error ? (
            <EmptyState icon={<AlertTriangle />} title="Nie udało się wczytać pulpitu" description={(q.error as Error).message} action={<Button onClick={() => void q.refetch()}>Spróbuj ponownie</Button>} />
          ) : (
            <div className="mx-auto grid max-w-6xl gap-4 lg:grid-cols-2">
              {widgets.filter((w) => w.visible).map((w) => (
                <div key={w.id} className={`min-w-0 ${w.id === 'decisions' || w.id === 'counters' ? 'lg:col-span-2' : ''}`}>
                  {render(w.id)}
                </div>
              ))}
              {data && data.unavailable.length > 0 && <p className="text-xs text-muted lg:col-span-2">Część danych jest chwilowo niedostępna ({data.unavailable.join(', ')}).</p>}
            </div>
          )}
          </>
        )}
      </div>
      {customizing && <CustomizeDialog widgets={widgets} onSave={(list) => saveDash({ widgets: list.map((w) => ({ id: w.id, visible: w.visible })) })} onClose={() => setCustomizing(false)} />}
    </div>
  );
}

function CustomizeDialog({ widgets, onSave, onClose }: { widgets: ReturnType<typeof resolveWidgets>; onSave: (w: ReturnType<typeof resolveWidgets>) => void; onClose: () => void }) {
  const [list, setList] = useState(widgets);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Dostosuj pulpit"
      description="Włącz lub wyłącz widżety i ustaw ich kolejność."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onSave(list);
              onClose();
            }}
          >
            Zapisz
          </Button>
        </>
      }
    >
      <ul className="divide-y divide-border rounded-lg border border-border">
        {list.map((w, i) => (
          <li key={w.id} className="flex items-center gap-2 px-3 py-2 text-sm">
            <Switch checked={w.visible} label={w.label} onChange={(v) => setList(list.map((x) => (x.id === w.id ? { ...x, visible: v } : x)))} />
            <span className="flex-1">{w.label}</span>
            <Button size="icon-sm" variant="ghost" aria-label="Wyżej" disabled={i === 0} onClick={() => setList(moveWidget(list, i, -1))}>
              <ArrowUp className="size-4" />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Niżej" disabled={i === list.length - 1} onClick={() => setList(moveWidget(list, i, 1))}>
              <ArrowDown className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

// ---- decisions ------------------------------------------------------------------------------------

function DecisionsWidget({ decisions }: { decisions: DashboardDecision[] }) {
  return (
    <Card>
      <CardHeader title={`Wymaga Twojej decyzji${decisions.length ? ` (${decisions.length})` : ''}`} description="Bramki, zgody dla agentów, prośby o wykonanie, zadania i wiadomości bez odpowiedzi." />
      {decisions.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted">
          <CheckCircle2 className="size-4 text-success" /> Nic na Ciebie nie czeka.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {decisions.map((d) => (
            <DecisionRow key={d.key} d={d} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function DecisionRow({ d }: { d: DashboardDecision }) {
  const qc = useQueryClient();
  const router = useRouter();
  const act = useMutation({
    mutationFn: async (action: DecisionAction['id']) => {
      const req = actionRequest(d, action);
      if (!req) throw new Error('Tej decyzji nie można podjąć z pulpitu');
      return api.post(req.path, req.body);
    },
    onSuccess: (_r, action) => {
      toast.success(action === 'reject' || action === 'decline' ? 'Odrzucono' : 'Zapisano decyzję');
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }),
  });
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={d.kind === 'handoff' || d.kind === 'tool_approval' || d.kind === 'workflow_gate' ? 'warning' : 'info'}>{DECISION_LABEL[d.kind]}</Badge>
          <span className="truncate font-medium">{d.title}</span>
          {d.kind === 'workflow_gate' && d.ref['rulesTotal'] && (
            <Badge tone={d.ref['rulesSatisfied'] === 'true' ? 'success' : 'neutral'} title="Reguły bramki spełnione">
              Reguły {d.ref['rulesMet']}/{d.ref['rulesTotal']}
            </Badge>
          )}
        </p>
        <p className="truncate text-xs text-muted">
          {[d.from, d.detail, when(d.createdAt)].filter(Boolean).join(' · ')}
        </p>
      </div>
      <div className="flex gap-1">
        {decisionActions(d).map((a) => (
          <Button key={a.id} size="sm" variant={a.tone === 'primary' ? 'primary' : 'ghost'} loading={act.isPending && act.variables === a.id} disabled={act.isPending} onClick={() => act.mutate(a.id)}>
            {a.label}
          </Button>
        ))}
        <Button size="sm" variant="outline" onClick={() => router.history.push(d.link)}>
          Otwórz
        </Button>
      </div>
    </li>
  );
}

// ---- counters -------------------------------------------------------------------------------------

function Stat({ icon, label, value, hint, to, tone }: { icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode; to?: string; tone?: 'danger' | 'warning' }) {
  const body = (
    <div className="h-full rounded-xl border border-border bg-surface p-3 transition-colors hover:border-accent/50">
      <p className="flex items-center gap-1.5 text-xs text-muted [&>svg]:size-3.5">
        {icon}
        {label}
      </p>
      <p className={`mt-1 text-2xl font-semibold ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : ''}`}>{value}</p>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </div>
  );
  return to ? (
    <Link to={to as never} className="block">
      {body}
    </Link>
  ) : (
    body
  );
}

function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  return (
    <span className="flex h-6 items-end gap-0.5" aria-label={`Nowe błędy w ostatnich dniach: ${values.join(', ')}`}>
      {values.map((v, i) => (
        <span key={i} className="w-2 rounded-sm bg-danger/70" style={{ height: `${Math.max(8, (v / max) * 100)}%` }} />
      ))}
    </span>
  );
}

function CountersWidget({ data }: { data: DashboardData }) {
  const c = data.counters;
  const open = (r: Record<string, number> | undefined) => Object.entries(r ?? {}).filter(([k]) => k !== 'done').reduce((s, [, n]) => s + n, 0);
  return (
    <Card>
      <CardHeader title="Liczniki i stan" />
      <div className="grid grid-cols-1 gap-3 p-4 min-[420px]:grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
        {c.errors && <Stat icon={<AlertTriangle />} label="Błędy do naprawy" value={c.errors.open} tone={c.errors.open ? 'danger' : undefined} hint={<Sparkline values={c.errors.perDay} />} to="/tasks" />}
        {c.tasks && (
          <Stat
            icon={<KanbanSquare />}
            label="Zadania (moje / zespołu)"
            value={`${open(c.tasks.mine)} / ${open(c.tasks.team)}`}
            hint={
              <span className="flex flex-wrap gap-x-2">
                {c.tasks.columns.slice(0, 5).map((col) => (
                  <span key={col.key}>
                    {col.label}: {c.tasks!.mine[col.key] ?? 0}/{c.tasks!.team[col.key] ?? 0}
                  </span>
                ))}
              </span>
            }
            to="/tasks"
          />
        )}
        {c.reviews && <Stat icon={<GitPullRequest />} label="Czeka na review" value={c.reviews.pullRequests + c.reviews.tasksInReview} hint={`PR: ${c.reviews.pullRequests} · zadania: ${c.reviews.tasksInReview}`} to="/tasks" />}
        {c.workflows && (
          <Stat
            icon={<Workflow />}
            label="Workflow"
            value={c.workflows.running + c.workflows.blocked}
            tone={c.workflows.failed ? 'warning' : undefined}
            hint={`w toku ${c.workflows.running} · zablokowane ${c.workflows.blocked} · nieudane (7 dni) ${c.workflows.failed}`}
            to="/workflows"
          />
        )}
        {c.agents && <Stat icon={<Bot />} label="Agenci teraz" value={c.agents.working} hint={c.agents.blocked ? `${c.agents.blocked} czeka na człowieka` : 'nikt nie czeka'} to="/agents" />}
        {c.automations && (
          <Stat
            icon={<Zap />}
            label="Automatyzacje z błędami"
            value={c.automations.failing}
            tone={c.automations.failing ? 'danger' : undefined}
            hint={c.automations.items[0] ? c.automations.items[0].name : 'wszystkie działają'}
            to="/automations"
          />
        )}
        {c.devices && <Stat icon={<Laptop />} label="Urządzenia online" value={`${c.devices.online} / ${c.devices.total}`} />}
      </div>
    </Card>
  );
}

function AgentsWidget({ data }: { data: DashboardData }) {
  const { org } = useSession();
  const items = data.counters.agents?.items ?? [];
  // the dashboard feed carries no avatars — borrow them (and slugs, for mascots) from the agent list
  const looks = useQuery({
    queryKey: ['dashboard', org.id, 'agent-looks'],
    queryFn: async () => (await api.get<{ agents: { id: string; slug: string; avatar: string | null }[] }>('/api/agents')).agents,
    enabled: items.length > 0,
    staleTime: 60_000,
  });
  const lookOf = new Map((looks.data ?? []).map((x) => [x.id, x]));
  return (
    <Card>
      <CardHeader title="Agenci pracujący teraz" />
      {items.length === 0 ? (
        <EmptyState size="sm" illustration={ILLUSTRATIONS.hive} title="Ul odpoczywa" description="Żaden agent teraz nie pracuje. Wspomnij @agenta na czacie albo przekaż mu zadanie." />
      ) : (
        <ul className="divide-y divide-border">
          {items.map((a) => (
            <li key={a.id}>
              <Link to={a.runId ? '/agents/runs/$runId' : '/agents/$agentId'} params={a.runId ? { runId: a.runId } : { agentId: a.id }} className="flex items-center gap-2 px-4 py-2 text-sm hover:bg-surface-2">
                <Avatar kind="agent" name={a.name} src={lookOf.get(a.id)?.avatar ?? null} slug={lookOf.get(a.id)?.slug ?? null} size="sm" />
                <span className="flex-1 truncate">{a.name}</span>
                <Badge tone={a.status === 'blocked' ? 'warning' : 'accent'}>{a.status === 'blocked' ? 'czeka na Ciebie' : 'pracuje'}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---- limits ---------------------------------------------------------------------------------------

function LimitsWidget({ limits, team }: { limits: ProviderLimits | null; team: DashboardData['teamLimits'] }) {
  return (
    <Card>
      <CardHeader
        title="Moje limity Claude"
        actions={
          <Link to="/team">
            <Button size="sm" variant="ghost" icon={<Users className="size-4" />}>
              Limity zespołu
            </Button>
          </Link>
        }
      />
      <div className="space-y-3 p-4 text-sm">
        {!limits || limits.windows.length === 0 ? (
          <p className="text-muted">
            Brak danych o limitach — połącz konto Claude w <a href="/settings?tab=ai-accounts" className="text-accent underline">Ustawienia → Konta AI</a>.
          </p>
        ) : (
          limits.windows.map((w) => (
            <div key={w.id}>
              <div className="flex justify-between text-xs">
                <span>{w.label}</span>
                <span className="text-muted">
                  {w.usedPercent == null ? '—' : `${Math.round(w.usedPercent)}% użyte`}
                  {w.resetsAt ? ` · reset ${new Date(w.resetsAt).toLocaleString('pl-PL', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}
                </span>
              </div>
              <LimitBar value={w.usedPercent == null ? null : Math.max(0, 100 - w.usedPercent)} />
            </div>
          ))
        )}
        {limits?.stale && <p className="text-xs text-muted">Ostatnio odczytane {when(limits.fetchedAt)}.</p>}
        {team && team.visible > 0 && (
          <p className="text-xs text-muted">
            {team.visible} {team.visible === 1 ? 'osoba udostępnia' : 'osób udostępnia'} Ci limity{team.available !== null ? `, najwięcej wolnego: ${team.available}%` : ''}.
          </p>
        )}
      </div>
    </Card>
  );
}

// ---- activity -------------------------------------------------------------------------------------

const ACTIVITY_ICON: Record<DashboardActivityItem['kind'], ReactNode> = {
  deploy: <Rocket />,
  workflow_finished: <Workflow />,
  agent_finished: <Bot />,
  artifact: <Inbox />,
  knowledge: <Inbox />,
  task_done: <CheckCircle2 />,
  handoff: <Users />,
};

function ActivityWidget({ items }: { items: DashboardActivityItem[] }) {
  const router = useRouter();
  return (
    <Card>
      <CardHeader title="Ostatnia aktywność" />
      {items.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted">
          <Activity className="size-4" /> Brak aktywności w ostatnich dniach.
        </p>
      ) : (
        <ol className="space-y-0 p-2">
          {items.map((a) => (
            <li key={a.key}>
              <button type="button" onClick={() => router.history.push(a.link)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2">
                <span className={`mt-0.5 [&>svg]:size-4 ${a.status === 'failed' ? 'text-danger' : a.status === 'succeeded' ? 'text-success' : 'text-muted'}`}>{a.status === 'failed' ? <XCircle /> : ACTIVITY_ICON[a.kind]}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{a.title}</span>
                  {a.detail && <span className="block truncate text-xs text-muted">{a.detail}</span>}
                </span>
                <span className="shrink-0 text-xs text-muted">{when(a.at)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
