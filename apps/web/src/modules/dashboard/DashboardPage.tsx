import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  AtSign,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  Handshake,
  Inbox,
  KeyRound,
  LayoutDashboard,
  MessageSquare,
  Rocket,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Workflow,
  XCircle,
} from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardData, type DashboardDecision, type DashboardSettings, type DashboardWidgetId, type HiveEventType, type ProviderLimits } from '@hive/contracts';
import { api, LimitBar, useFeature, useSession, ws } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, Dialog, EmptyState, ILLUSTRATIONS, PageHeader, Select, Spinner, Switch, Tabs, toast } from '@/ui';
import { InboxView } from './InboxView';
import { CountersWidget } from './CountersWidget';
import { actionRequest, DASHBOARD_EVENTS, DECISION_LABEL, decisionActions, moveWidget, plural, resolveWidgets, type DecisionAction, type WidgetId } from './logic';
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
          <div className="mx-auto mb-4 flex max-w-6xl items-center justify-end gap-2">
            <Select aria-label="Projekt" className="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId ?? ''} onChange={(e) => saveDash({ projectId: e.target.value || null })}>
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
            <div className="mx-auto grid max-w-6xl gap-4 sm:gap-5 lg:grid-cols-2">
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

const DECISION_ICON: Record<DashboardDecision['kind'], ReactNode> = {
  workflow_gate: <ShieldCheck />,
  workflow_review: <Eye />,
  human_task: <ClipboardCheck />,
  tool_approval: <KeyRound />,
  handoff: <Handshake />,
  mention: <AtSign />,
  dm: <MessageSquare />,
};

/** The heart of the page: what waits for the viewer — dominant when there is something, calm when not. */
function DecisionsWidget({ decisions }: { decisions: DashboardDecision[] }) {
  const n = decisions.length;
  if (n === 0) {
    return (
      <section aria-labelledby="dash-decisions" className="flex items-center gap-4 rounded-2xl border border-success/25 bg-success-soft/50 px-4 py-4 sm:px-6 sm:py-5 dark:bg-success-soft/40">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-success-soft text-success ring-1 ring-success/20 sm:size-12">
          <CheckCircle2 className="size-6" />
        </span>
        <div className="min-w-0">
          <h2 id="dash-decisions" className="text-base font-semibold sm:text-lg">
            Nic na Ciebie nie czeka
          </h2>
          <p className="text-sm text-muted">Brak bramek, zgód i próśb do decyzji. Damy znać, gdy coś się pojawi.</p>
        </div>
      </section>
    );
  }
  return (
    <section aria-labelledby="dash-decisions" className="relative overflow-hidden rounded-2xl border border-accent/40 bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(245_158_11/0.35)] dark:shadow-[0_8px_28px_-14px_rgb(245_158_11/0.4)]">
      <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-accent" />
      <div className="flex items-center gap-4 bg-gradient-to-b from-accent-soft/70 to-transparent px-4 pb-4 pt-5 sm:px-6 dark:from-accent-soft/50">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-accent text-2xl font-semibold tabular-nums text-accent-fg shadow-sm sm:size-14 sm:text-[1.75rem]" aria-hidden>
          {n > 99 ? '99+' : n}
        </span>
        <div className="min-w-0">
          <h2 id="dash-decisions" className="text-lg font-semibold leading-tight sm:text-xl">
            Wymaga Twojej decyzji <span className="sr-only">({n})</span>
          </h2>
          <p className="mt-0.5 text-sm text-muted">
            {n} {plural(n, 'sprawa czeka', 'sprawy czekają', 'spraw czeka')} na Ciebie<span className="hidden sm:inline"> — bramki, zgody dla agentów, prośby i wiadomości</span>.
          </p>
        </div>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {decisions.map((d) => (
          <DecisionRow key={d.key} d={d} />
        ))}
      </ul>
    </section>
  );
}

const URGENT_KINDS: DashboardDecision['kind'][] = ['handoff', 'tool_approval', 'workflow_gate'];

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
  const urgent = URGENT_KINDS.includes(d.kind);
  const actions = decisionActions(d);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3.5 transition-colors hover:bg-surface-2/60 sm:px-6">
      <span className={`grid size-9 shrink-0 place-items-center rounded-xl [&>svg]:size-[18px] ${urgent ? 'bg-accent-soft text-warning' : 'bg-info-soft text-info'}`} aria-hidden>
        {DECISION_ICON[d.kind]}
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[15px] font-medium">{d.title}</span>
          {d.kind === 'workflow_gate' && d.ref['rulesTotal'] && (
            <Badge className="shrink-0" tone={d.ref['rulesSatisfied'] === 'true' ? 'success' : 'neutral'} title="Reguły bramki spełnione">
              Reguły {d.ref['rulesMet']}/{d.ref['rulesTotal']}
            </Badge>
          )}
        </p>
        <p className="mt-0.5 truncate text-xs text-muted">
          <span className={`font-medium ${urgent ? 'text-warning' : 'text-info'}`}>{DECISION_LABEL[d.kind]}</span>
          {[d.from, d.detail, when(d.createdAt)].filter(Boolean).map((part, i) => (
            <span key={i}> · {part}</span>
          ))}
        </p>
      </div>
      <div className="flex w-full flex-wrap justify-end gap-1.5 sm:w-auto">
        {actions.map((a) => (
          <Button key={a.id} size="sm" variant={a.tone === 'primary' ? 'primary' : 'ghost'} loading={act.isPending && act.variables === a.id} disabled={act.isPending} onClick={() => act.mutate(a.id)}>
            {a.label}
          </Button>
        ))}
        <Button size="sm" variant={actions.length ? 'outline' : 'primary'} icon={<ArrowRight className="size-4" />} onClick={() => router.history.push(d.link)}>
          Otwórz
        </Button>
      </div>
    </li>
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
            Brak danych o limitach — połącz konto Claude w <a href="/settings?tab=ai-accounts" className="text-accent-hover underline">Ustawienia → Konta AI</a>.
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
