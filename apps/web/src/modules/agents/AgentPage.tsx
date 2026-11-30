import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { Bot, ChevronRight, Laptop, Pencil, Play, Plug, Power, PowerOff, Server, ShieldCheck, Sparkles, UserCheck } from 'lucide-react';
import { AGENT_INVOCATION_MODE_LABELS, DEFAULT_AGENT_INVOCATION_POLICY, RUN_TRIGGER_LABELS } from '@hive/contracts';
import { PublishButton, RightPanel, RunnerSelect, runnerLabel, useProjectRepos, useRunnerDeviceList, useServerCapability, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, EmptyState, HoldButton, Kbd, Markdown, Select, Spinner, StatusText, Textarea, agentStatus, toast } from '@/ui';
import { useAgent, useAgentOptions, useAgentRuns, useApprovals, useMarkSeen, useSetAgentDisabled, useStartRun } from './api';
import { providerPlanSupport } from './plan-first';
import { AgentUsageCard } from './UsagePanel';
import { AgentMemoryCard } from './AgentMemoryCard';
import { AgentPermissionRulesCard } from './permission-rules';
import { AutonomyCard, RunAutonomySelect, type RunAutonomyChoice } from './autonomy';
import { AgentFeedbackCard, AgentProposals } from './learning';
import { ApprovalCard } from './ApprovalCard';
import { AgentSetupCard, AgentSetupResume } from './AgentSetup';
import { AgentAvatar, AgentStatusBadge, RunStatusBadge } from './components';
import { duration, PERMISSIONS, relativeTime, runTitle } from './format';
import type { AgentDetails, AgentRunDetails } from './types';
import type { PublishPayload } from '@/shell';

/** Agent definition → org marketplace item (AGENT.md = instructions). */
export function agentPublishPayload(agent: AgentDetails): PublishPayload {
  return {
    kind: 'agent',
    slug: agent.slug,
    name: agent.name,
    description: agent.description || agent.role || '',
    icon: agent.avatar,
    category: 'agents',
    content: agent.instructions || `# ${agent.name}\n`,
    agent: {
      role: agent.role || agent.name,
      persona: [agent.persona, agent.traits?.length ? `Cechy: ${agent.traits.join(', ')}` : ''].filter(Boolean).join('\n\n'),
      model: agent.model ?? 'sonnet',
      provider: agent.provider,
      permissions: agent.permissions,
      skills: agent.skills,
      apps: agent.apps,
      avatar: agent.avatar,
    },
  };
}

/** where a run executed: device runs vs server runs (Hive5 Core / in-process) */
function RunnerBadge({ run }: { run: AgentRunDetails }) {
  const devices = useRunnerDeviceList();
  if (run.runner.startsWith('device:')) {
    return (
      <Badge title={runnerLabel(run.runner, devices.data ?? [])}>
        <Laptop className="mr-1 inline size-3" />
        urządzenie
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" title={run.runtime === 'core' ? 'Serwer Hive5 (Hive5 Core)' : 'Serwer Hive5'}>
      <Server className="mr-1 inline size-3" />
      serwer
    </Badge>
  );
}

function RunRow({ run }: { run: AgentRunDetails }) {
  const navigate = useNavigate();
  return (
    <li>
      <button type="button" onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: run.id } })} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{runTitle(run)}</p>
          <p className="truncate text-xs text-muted">
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
            {run.provenance
              ? ` · ${RUN_TRIGGER_LABELS[run.provenance.kind]}${run.context.channelId ? ' (czat)' : ''}`
              : run.context.channelId
                ? ' · z czatu'
                : run.context.workflowRunId
                  ? ' · z workflow'
                  : run.context.automationId
                    ? ' · z automatyzacji'
                    : ''}
            {run.payer?.name ? ` · na limicie: ${run.payer.name}` : ''}
          </p>
        </div>
        <RunnerBadge run={run} />
        <RunStatusBadge status={run.status} />
        <ChevronRight className="size-4 shrink-0 text-subtle" />
      </button>
    </li>
  );
}

function StartRun({ agent, focusSignal = 0 }: { agent: AgentDetails; /** bumped to put the cursor in the prompt (setup checklist „Pierwsze zadanie”) */ focusSignal?: number }) {
  const { project, projects } = useSession();
  const navigate = useNavigate();
  const start = useStartRun(agent.id);
  const [prompt, setPrompt] = useState('');
  const [projectId, setProjectId] = useState<string>(project?.id ?? '');
  const [runner, setRunner] = useState<string | null>(null);
  // PLQ-453 (D36): the repository the run works in (a git worktree); empty = the agent's own directory
  const repoServer = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(repoServer && projectId ? projectId : null);
  const [repoId, setRepoId] = useState('');
  const repoValue = repos.some((r) => r.id === repoId) ? repoId : '';
  // PLQ-433: „Najpierw plan” for this run (an agent that always plans first cannot be switched off here)
  const [planFirst, setPlanFirst] = useState(false);
  const providers = useAgentOptions().data?.providers;
  const planSupport = providerPlanSupport(providers, agent.provider);
  // PLQ-427: a Codex agent runs on the person's Codex account, not Claude
  const providerName = providers?.find((p) => p.id === agent.provider)?.name ?? null;
  const planFirstOn = Boolean(agent.planFirst) || planFirst;
  const planServer = useServerCapability('plan-first') !== false;
  // PLQ-430: the level of this one run (empty = inherited); Full asks for press-and-hold on „Uruchom”
  const [autonomy, setAutonomy] = useState<RunAutonomyChoice>('');
  // „Zleć zadanie” on a profile card opens the agent with ?task=1: start typing right away
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const wantsTask = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['task'] !== undefined });
  useEffect(() => {
    if (!wantsTask && !focusSignal) return;
    promptRef.current?.focus({ preventScroll: true });
    promptRef.current?.scrollIntoView({ block: 'center' });
  }, [wantsTask, focusSignal]);
  const launch = () => {
    if (!prompt.trim()) return;
    start.mutate(
      {
        prompt: prompt.trim(),
        ...(projectId ? { projectId } : {}),
        ...(projectId && repoValue ? { repoId: repoValue } : {}),
        ...(runner ? { runnerTarget: runner } : {}),
        ...(autonomy ? { autonomyLevel: autonomy } : {}),
        ...(planFirst && !agent.planFirst ? { planFirst: true } : {}),
      },
      {
        onSuccess: (run) => {
          setPrompt('');
          void navigate({ to: '/agents/runs/$runId', params: { runId: run.id } });
        },
        onError: (err) => toast.error('Nie udało się uruchomić agenta', { description: (err as Error).message }),
      },
    );
  };
  // Full starts only through the press-and-hold button (Enter / Ctrl+Enter must not skip it)
  const submit = () => {
    if (autonomy === 'full') {
      toast.info('Przytrzymaj przycisk, aby uruchomić z pełną autonomią');
      return;
    }
    launch();
  };
  return (
    <Card>
      <CardHeader title="Zleć zadanie" description={`Agent działa w Twoim imieniu, na Twoim koncie${providerName ? ` ${providerName}` : ' AI'}.`} />
      <form
        className="space-y-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Textarea
          ref={promptRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={`Co ma zrobić ${agent.name}?`}
          className="min-h-28"
          aria-label="Polecenie dla agenta"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-auto max-w-full min-w-40 flex-1 sm:flex-none" aria-label="Projekt">
            <option value="">Bez projektu</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          {repos.length > 0 && (
            <Select
              value={repoValue}
              onChange={(e) => setRepoId(e.target.value)}
              className="w-auto max-w-full min-w-40 flex-1 sm:flex-none"
              aria-label="Repozytorium"
              title="W którym repozytorium agent pracuje (git worktree). Bez repozytorium agent pracuje w swoim katalogu."
            >
              <option value="">Bez repozytorium</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.primary && repos.length > 1 ? ' · główne' : ''}
                </option>
              ))}
            </Select>
          )}
          <RunnerSelect
            value={runner}
            onChange={setRunner}
            defaultLabel={`Domyślnie: ${runnerLabel(agent.runnerTarget)}`}
            className="w-auto max-w-full min-w-40 flex-1 sm:flex-none"
            aria-label="Gdzie uruchomić"
          />
          <RunAutonomySelect value={autonomy} onChange={setAutonomy} place={{ agentId: agent.id, ...(projectId ? { projectId } : {}) }} />
          {planServer && (
            <label
              className={cn('inline-flex h-control-md items-center gap-2 rounded-lg px-1 text-sm', planSupport.status === 'unsupported' && 'text-muted')}
              title={
                planSupport.status === 'unsupported'
                  ? planSupport.reason
                  : agent.planFirst
                    ? 'Ten agent zawsze najpierw przedstawia plan.'
                    : 'Agent najpierw przedstawi plan do akceptacji; do tego czasu pracuje tylko do odczytu.'
              }
            >
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={planFirstOn && planSupport.status === 'supported'}
                disabled={Boolean(agent.planFirst) || planSupport.status === 'unsupported'}
                onChange={(e) => setPlanFirst(e.target.checked)}
              />
              Najpierw plan
            </label>
          )}
          <span className="hidden text-xs text-subtle sm:inline">
            <Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd>
          </span>
          {autonomy === 'full' ? (
            <HoldButton
              size="md"
              variant="primary"
              className="ml-auto"
              hint="Przytrzymaj, aby uruchomić z pełną autonomią"
              confirmLabel="Uruchom z Full"
              loading={start.isPending}
              disabled={!prompt.trim()}
              onConfirm={launch}
            >
              Przytrzymaj: uruchom z Full
            </HoldButton>
          ) : (
            <Button type="submit" variant="primary" className="ml-auto" icon={<Play className="size-4" />} loading={start.isPending} disabled={!prompt.trim()}>
              Uruchom
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}

function Details({ agent }: { agent: AgentDetails }) {
  const [showInstructions, setShowInstructions] = useState(false);
  const devices = useRunnerDeviceList();
  return (
    <Card>
      <dl className="space-y-3 p-4 text-sm">
        {agent.description && <p className="text-muted">{agent.description}</p>}
        {agent.traits.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {agent.traits.map((t) => (
              <Badge key={t}>{t}</Badge>
            ))}
          </div>
        )}
        {agent.persona && <p className="italic">{agent.persona}</p>}
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-muted" />
          <dt className="sr-only">Model</dt>
          <dd>
            {agent.provider} · {agent.model}
          </dd>
        </div>
        <div className="flex items-start gap-2">
          {agent.runnerTarget === 'server' ? <Server className="mt-0.5 size-4 text-muted" /> : <Laptop className="mt-0.5 size-4 text-muted" />}
          <dt className="sr-only">Gdzie działa</dt>
          <dd>
            <span className="font-medium">{runnerLabel(agent.runnerTarget, devices.data ?? [])}</span>
            <span className="block text-xs text-muted">
              {agent.runnerTarget === 'server' ? 'Działa na serwerze, także po zamknięciu laptopa.' : 'Działa lokalnie na urządzeniu; gdy jest offline, przebieg czeka.'}
            </span>
          </dd>
        </div>
        <div className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-4 text-muted" />
          <dd>
            <span className="font-medium">{PERMISSIONS[agent.permissions].label}</span>
            <span className="block text-xs text-muted">{PERMISSIONS[agent.permissions].description}</span>
          </dd>
        </div>
        <div className="flex items-start gap-2">
          <UserCheck className="mt-0.5 size-4 text-muted" />
          <dt className="sr-only">Kto może wołać</dt>
          <dd>
            <span className="font-medium">Kto może mnie wołać: {AGENT_INVOCATION_MODE_LABELS[(agent.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY).mode].toLowerCase()}</span>
            <span className="block text-xs text-muted">Właściciel w czacie: !stop, !reset, !off, !on.</span>
          </dd>
        </div>
        {agent.skills.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Sparkles className="mr-1 size-4 text-muted" />
            {agent.skills.map((s) => (
              <Badge key={s}>{s}</Badge>
            ))}
          </div>
        )}
        {agent.apps.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Plug className="mr-1 size-4 text-muted" />
            {agent.apps.map((s) => (
              <Badge key={s}>{s}</Badge>
            ))}
          </div>
        )}
        <AgentSetupResume agent={agent} />
        <p className="text-xs text-subtle">{agent.source === 'marketplace' ? `Z Marketplace (${agent.sourceSlug}) · wersja ${agent.version}` : `Własny agent · wersja ${agent.version}`}</p>
        {agent.instructions && (
          <div>
            <button type="button" className="text-sm font-medium text-accent-hover hover:underline dark:text-accent" onClick={() => setShowInstructions((s) => !s)}>
              {showInstructions ? 'Ukryj instrukcje' : 'Pokaż instrukcje'}
            </button>
            {showInstructions && (
              <div className="mt-2 max-h-96 overflow-y-auto rounded-lg border border-border bg-surface-2 p-3 scrollbar-thin">
                <Markdown>{agent.instructions}</Markdown>
              </div>
            )}
          </div>
        )}
      </dl>
    </Card>
  );
}

/**
 * The „Profil agenta” block: the agent page's right sidebar, and the agent profile other screens
 * show through the `profile.agent` slot (the chat's right sidebar, PLQ-463).
 */
export function AgentProfileBlock({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  return (
    <>
      <Details agent={agent} />
      <AgentUsageCard agent={agent} />
      <AgentFeedbackCard agent={agent} canManage={canManage} />
      <AgentMemoryCard agentId={agent.id} />
      <AutonomyCard place={{ agentId: agent.id }} description="Ile ten agent może rozstrzygnąć sam w Twoich przebiegach, gdy operacja wymaga zgody." />
      <AgentPermissionRulesCard agentId={agent.id} />
    </>
  );
}

export function AgentPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const navigate = useNavigate();
  const { data, isLoading, error } = useAgent(agentId);
  const runs = useAgentRuns(agentId);
  const { user, hasRole } = useSession();
  const toggle = useSetAgentDisabled();
  const setDisabled = (disabled: boolean) =>
    toggle.mutate(
      { agentId, disabled },
      {
        onSuccess: (a) => toast.success(disabled ? `Wyłączono agenta ${a.name}` : `Włączono agenta ${a.name}`),
        onError: (err) => toast.error(disabled ? 'Nie udało się wyłączyć agenta' : 'Nie udało się włączyć agenta', { description: (err as Error).message }),
      },
    );
  const { data: approvals } = useApprovals();
  const seen = useMarkSeen();
  const [taskFocus, setTaskFocus] = useState(0);
  const agent = data?.agent;

  // looking at the agent marks its latest turn as seen (done → idle)
  const status = agent?.status;
  const turn = agent?.turn;
  useEffect(() => {
    if (agentId && status === 'done') seen.mutate(agentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, status, turn]);

  if (isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (error || !agent) return <EmptyState className="h-full" icon={<Bot />} title="Nie znaleziono agenta" description={(error as Error | null)?.message ?? 'Agent mógł zostać usunięty.'} />;

  const pending = (approvals ?? []).filter((a) => a.agentId === agent.id);
  const list = runs.data ?? data.runs;
  const activeRunId = list.find((r) => r.status === 'running' || r.status === 'blocked')?.id ?? null;
  const canManage = (agent.ownerId ?? agent.authorId) === user.id || hasRole('admin');

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-3 sm:px-6">
        <AgentAvatar agent={agent} size="lg" withStatus live runId={activeRunId} />
        {/* phones: the name keeps its room, the actions wrap to the next row */}
        <div className="min-w-[min(12rem,60%)] flex-1">
          <h1 className="truncate text-lg font-semibold">{agent.name}</h1>
          {agentStatus(agent) ? (
            <p className="flex text-sm text-fg">
              <StatusText status={agentStatus(agent)} until />
            </p>
          ) : (
            <p className="truncate text-sm text-muted">{agent.role || 'Agent'}</p>
          )}
        </div>
        {agent.disabledAt ? <Badge tone="danger">Wyłączony</Badge> : <AgentStatusBadge status={agent.status} />}
        {canManage && !agent.disabledAt && (
          <Button
            variant="ghost"
            icon={<PowerOff className="size-4" />}
            loading={toggle.isPending}
            onClick={() => setDisabled(true)}
            title="Agent przestanie odpowiadać na wzmianki i działać w workflow (jak !off)"
          >
            <span className="hidden sm:inline">Wyłącz</span>
          </Button>
        )}
        <PublishButton
          kind="agent"
          slug={agent.slug}
          name={agent.name}
          disabledReason={agent.source === 'marketplace' ? 'Agent pochodzi z marketplace — opublikuj jego kopię' : undefined}
          build={() => agentPublishPayload(agent)}
        />
        <Button variant="outline" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/agents/$agentId/edit', params: { agentId: agent.id } })}>
          <span className="hidden sm:inline">Edytuj</span>
        </Button>
      </div>
      {agent.disabledAt && (
        <div role="status" className="flex flex-wrap items-center gap-3 border-b border-danger/30 bg-danger-soft/30 px-4 py-2.5 text-sm sm:px-6">
          <PowerOff className="size-4 shrink-0 text-danger" aria-hidden />
          <p className="min-w-0 flex-1">
            Agent jest wyłączony od {relativeTime(agent.disabledAt)}. Nie odpowiada na wzmianki i nie uruchamia się w workflow ani automatyzacjach.
            {!canManage && ' Włączyć go może właściciel albo administrator.'}
          </p>
          {canManage && (
            <Button size="sm" variant="primary" icon={<Power className="size-3.5" />} loading={toggle.isPending} onClick={() => setDisabled(false)}>
              Włącz
            </Button>
          )}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
          {pending.map((a) => (
            <ApprovalCard key={a.id} approval={a} />
          ))}
          <AgentProposals agent={agent} canManage={canManage} />
          {canManage && <AgentSetupCard agent={agent} onFirstTask={() => setTaskFocus((n) => n + 1)} />}
          <StartRun agent={agent} focusSignal={taskFocus} />
          <Card>
            <CardHeader title="Historia pracy" description={list.length ? undefined : 'Agent jeszcze nic nie zrobił.'} />
            {list.length > 0 && (
              <ul className="divide-y divide-border">
                {list.map((r) => (
                  <RunRow key={r.id} run={r} />
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      {/* the right sidebar (PLQ-444): ⌥⌘\ / the top bar on desktop, the header's button on phones */}
      <RightPanel title="Profil agenta">
        <AgentProfileBlock agent={agent} canManage={canManage} />
      </RightPanel>
    </div>
  );
}
