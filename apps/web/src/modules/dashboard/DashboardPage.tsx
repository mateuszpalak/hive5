import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Inbox,
  LayoutDashboard,
  RotateCcw,
  Rocket,
  SlidersHorizontal,
  Users,
  Workflow,
  XCircle,
} from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardData, type DashboardSettings, type HiveEventType, type ProviderLimits } from '@hive/contracts';
import { api, LimitBar, useFeature, useSession, ws } from '@/shell';
import { Button, Card, CardHeader, EmptyState, PageHeader, Select, Spinner, Tabs, toast } from '@/ui';
import { InboxView } from './InboxView';
import { relativeTime } from './inbox-logic';
import { CountersWidget } from './CountersWidget';
import { DASHBOARD_EVENTS, failedRuns, resolveWidgets, splitDecisions, WORKFLOW_DECISION_KINDS, type ResolvedWidget, type WidgetId } from './logic';
import { DashboardGrid } from './DashboardGrid';
import { DecisionsWidget } from './DecisionsWidget';
import { AgentsWidget } from './AgentsWidget';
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

const when = (iso: string) => relativeTime(iso);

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
  const saved = resolveWidgets(dash);
  const q = useDashboard(projectId);
  // edit mode works on a draft: „Gotowe” saves it to UserSettings.dashboard, „Anuluj” drops it
  const [draft, setDraft] = useState<ResolvedWidget[] | null>(null);
  const editing = draft !== null;
  const widgets = draft ?? saved;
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
  // what the decision hero already lists is not repeated by the counters (one signal per problem)
  const heroOn = widgets.some((w) => w.id === 'decisions' && w.visible);
  const heroShows = useMemo(
    () => (heroOn && data ? { failedRuns: failedRuns(data.activity).length > 0, workflowDecisions: splitDecisions(data.decisions).decide.some((d) => WORKFLOW_DECISION_KINDS.includes(d.kind)) } : {}),
    [heroOn, data],
  );

  const saveDash = (patch: Partial<DashboardSettings>) => void updateSettings({ dashboard: { ...dash, ...patch } }).catch((err: unknown) => toast.error('Nie udało się zapisać', { description: (err as Error).message }));
  const finishEditing = () => {
    if (draft && draft.some((w, i) => w.id !== saved[i]?.id || w.visible !== saved[i]?.visible)) saveDash({ widgets: draft.map((w) => ({ id: w.id, visible: w.visible })) });
    setDraft(null);
  };

  const render = (id: WidgetId): ReactNode => {
    if (!data) return null;
    switch (id) {
      case 'reminders':
        return <RemindersWidget key={id} />;
      case 'usage':
        return <UsageWidget key={id} />;
      case 'decisions':
        return <DecisionsWidget key={id} decisions={data.decisions} activity={data.activity} {...(inboxOn ? { onOpenInbox: () => chooseTab('inbox') } : {})} />;
      case 'counters':
        return <CountersWidget key={id} data={data} shownElsewhere={heroShows} />;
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
          {editing ? (
            <div className="sticky -top-4 z-10 mx-auto mb-4 sm:-top-6 flex max-w-6xl flex-wrap items-center gap-2 rounded-xl border border-border bg-surface/90 px-3 py-2 shadow-raised backdrop-blur-md">
              <p className="min-w-0 flex-1 basis-56 text-sm">
                <span className="font-semibold">Układasz pulpit.</span> <span className="text-muted">Przeciągnij widżet za uchwyt albo użyj strzałek.</span>
              </p>
              <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setDraft(resolveWidgets(undefined))}>
                Domyślny układ
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Anuluj
              </Button>
              <Button size="sm" variant="primary" icon={<Check className="size-4" />} onClick={finishEditing}>
                Gotowe
              </Button>
            </div>
          ) : (
            <div className="mx-auto mb-4 flex max-w-6xl items-center justify-end gap-2">
              <Select aria-label="Projekt" className="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId ?? ''} onChange={(e) => saveDash({ projectId: e.target.value || null })}>
                <option value="">Wszystkie projekty</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="ghost" icon={<SlidersHorizontal className="size-4" />} onClick={() => setDraft(saved)}>
                Dostosuj
              </Button>
            </div>
          )}
          {q.isLoading ? (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          ) : q.error ? (
            <EmptyState icon={<AlertTriangle />} title="Nie udało się wczytać pulpitu" description={(q.error as Error).message} action={<Button onClick={() => void q.refetch()}>Spróbuj ponownie</Button>} />
          ) : (
            <DashboardGrid
              widgets={widgets}
              editing={editing}
              onChange={(next) => setDraft((cur) => (typeof next === 'function' ? next(cur ?? saved) : next))}
              render={render}
              after={
                <>
                  {!widgets.some((w) => w.visible) && (
                    <p className="text-sm text-muted lg:col-span-2">
                      Wszystkie widżety są ukryte.{' '}
                      <button type="button" className="text-link underline underline-offset-2 hover:text-link-hover" onClick={() => setDraft(saved)}>
                        Dostosuj pulpit
                      </button>
                      , aby je pokazać.
                    </p>
                  )}
                  {data && data.unavailable.length > 0 && <p className="text-xs text-muted lg:col-span-2">Część danych jest chwilowo niedostępna ({data.unavailable.join(', ')}).</p>}
                </>
              }
            />
          )}
          </>
        )}
      </div>
    </div>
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
