import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { Bot, ChevronRight, Laptop, Pencil, Pin, PinOff, Play, Plug, Power, PowerOff, Server, ShieldCheck, Sparkles, UserCheck } from 'lucide-react';
import { DEFAULT_AGENT_INVOCATION_POLICY, runEndOf } from '@hive/contracts';
import {
  checkDecideAndReport,
  decideAndReportDraft,
  DecideAndReportFields,
  decideAndReportMessages,
  PublishButton,
  RunnerSelect,
  RunnerSettingsLink,
  runnerLabel,
  ServerSandboxWarning,
  ProjectScopeSelect,
  useProjectRepos,
  useProjectScope,
  useRunnerDeviceList,
  useServerCapability,
  pinAgentLabel,
  usePinnedAgents,
  useSession,
  type PlanContext,
} from '@/shell';
import { Badge, Button, Card, CardHeader, cn, EmptyState, shortcutTooltip, HoldButton, Markdown, Select, Spinner, StatusText, Textarea, agentStatus, toast } from '@/ui';
import { useAgent, useAgentOptions, useAgentRuns, useApprovals, useMarkSeen, useSetAgentDisabled, useStartRun } from './api';
import { AgentNetworkSummary } from './network';
import { providerPlanSupport } from './plan-first';
import { AgentUsageCard } from './UsagePanel';
import { AgentMemoryCard } from './AgentMemoryCard';
import { AgentPermissionRulesCard } from './permission-rules';
import { AutonomyCard, RunAutonomySelect, type RunAutonomyChoice } from './autonomy';
import { AgentFeedbackCard, AgentProposals } from './learning';
import { ApprovalCard } from './ApprovalCard';
import { AgentSetupCard, AgentSetupResume } from './AgentSetup';
import { AgentAvatar, AgentStatusBadge, RunStatusBadge } from './components';
import { duration, INVOCATION_MODE_LABEL, PERMISSIONS, relativeTime, RUN_TRIGGER_LABEL, runTitle } from './format';
import type { AgentDetails, AgentRunDetails } from './types';
import type { PublishPayload } from '@/shell';
import { profileMessages } from './profile.messages';
import { decideAndReportError, useDecideAndReportAvailable } from './start-flow';

const { t: tr } = profileMessages;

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
      persona: [agent.persona, agent.traits?.length ? tr('publish.traits', { traits: agent.traits.join(', ') }) : ''].filter(Boolean).join('\n\n'),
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
        {tr('runner.device')}
      </Badge>
    );
  }
  return (
    <Badge tone="neutral" title={run.runtime === 'core' ? tr('runner.serverCore') : tr('runner.server')}>
      <Server className="mr-1 inline size-3" />
      {tr('runner.serverShort')}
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
              ? ` · ${RUN_TRIGGER_LABEL[run.provenance.kind]}${run.context.channelId ? tr('row.chat') : ''}`
              : run.context.channelId
                ? tr('row.fromChat')
                : run.context.workflowRunId
                  ? tr('row.fromWorkflow')
                  : run.context.automationId
                    ? tr('row.fromAutomation')
                    : ''}
            {run.payer?.name ? tr('row.onLimit', { name: run.payer.name }) : ''}
          </p>
        </div>
        <RunnerBadge run={run} />
        <RunStatusBadge status={run.status} />
        <ChevronRight className="size-4 shrink-0 text-subtle" />
      </button>
    </li>
  );
}

function StartRun({ agent, focusSignal = 0 }: { agent: AgentDetails; /** bumped to put the cursor in the prompt (setup checklist "First task") */ focusSignal?: number }) {
  const { project, projects, settings } = useSession();
  // PLQ-617 (D67 b1): "Wait for me" for this run; the person's default from Settings → Agents
  const resumeServer = useServerCapability('run-resume-window') === true;
  const [waitForMe, setWaitForMe] = useState(() => runEndOf(settings).mode === 'wait');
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
  // PLQ-433: "Plan first" for this run (an agent that always plans first cannot be switched off here)
  const [planFirst, setPlanFirst] = useState(false);
  const providers = useAgentOptions().data?.providers;
  const planSupport = providerPlanSupport(providers, agent.provider);
  // PLQ-427: a Codex agent runs on the person's Codex account, not Claude
  const providerName = providers?.find((p) => p.id === agent.provider)?.name ?? null;
  const planFirstOn = Boolean(agent.planFirst) || planFirst;
  const planServer = useServerCapability('plan-first') !== false;
  // PLQ-561 (D57): "Decide and report" for this run (off by default; the server checks who may)
  const decideAvailable = useDecideAndReportAvailable();
  const [decide, setDecide] = useState(() => decideAndReportDraft());
  const decideOn = decideAvailable && decide.on;
  const planContext: PlanContext = { locked: Boolean(agent.planFirst), unsupported: planSupport.status === 'unsupported' };
  const decideCheck = checkDecideAndReport({ ...decide, on: decideOn }, planContext);
  const decideInvalid = decideOn && !decideCheck.settings;
  // PLQ-430: the level of this one run (empty = inherited); Full asks for press-and-hold on "Run"
  const [autonomy, setAutonomy] = useState<RunAutonomyChoice>('');
  // "Assign a task" on a profile card opens the agent with ?task=1: start typing right away
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const wantsTask = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['task'] !== undefined });
  useEffect(() => {
    if (!wantsTask && !focusSignal) return;
    promptRef.current?.focus({ preventScroll: true });
    promptRef.current?.scrollIntoView({ block: 'center' });
  }, [wantsTask, focusSignal]);
  const launch = () => {
    if (!prompt.trim()) return;
    if (decideInvalid) {
      toast.error(decideAndReportMessages.t('invalid'));
      return;
    }
    start.mutate(
      {
        prompt: prompt.trim(),
        ...(projectId ? { projectId } : {}),
        ...(projectId && repoValue ? { repoId: repoValue } : {}),
        ...(runner ? { runnerTarget: runner } : {}),
        ...(autonomy ? { autonomyLevel: autonomy } : {}),
        // with "Decide and report" the plan question of the mode decides (`planFirstAtStart`)
        ...(!decideOn && planFirst && !agent.planFirst ? { planFirst: true } : {}),
        ...(decideOn && decideCheck.settings ? { longFlow: decideCheck.settings } : {}),
        ...(resumeServer && waitForMe ? { waitForMe: true } : {}),
      },
      {
        onSuccess: (run) => {
          setPrompt('');
          void navigate({ to: '/agents/runs/$runId', params: { runId: run.id } });
        },
        onError: (err) => {
          const refusal = decideOn ? decideAndReportError(err) : null;
          if (refusal) toast.error(refusal.title, { description: refusal.description });
          else toast.error(tr('start.failed'), { description: (err as Error).message });
        },
      },
    );
  };
  // Full starts only through the press-and-hold button (Enter / Ctrl+Enter must not skip it)
  const submit = () => {
    if (autonomy === 'full') {
      toast.info(tr('start.holdHint'));
      return;
    }
    launch();
  };
  return (
    <Card>
      <CardHeader title={tr('start.title')} description={providerName ? tr('start.description', { provider: providerName }) : tr('start.descriptionAi')} />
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
          placeholder={tr('start.placeholder', { name: agent.name })}
          className="min-h-28"
          aria-label={tr('start.label')}
        />
        {decideAvailable && <DecideAndReportFields draft={decide} onChange={setDecide} plan={planContext} errors={decideCheck.errors} />}
        <div className="flex flex-wrap items-center gap-2">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-auto max-w-full min-w-40 flex-1 sm:flex-none" aria-label={tr('start.project')}>
            <option value="">{tr('start.noProject')}</option>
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
              aria-label={tr('start.repo')}
              title={tr('start.repoTitle')}
            >
              <option value="">{tr('start.noRepo')}</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.primary && repos.length > 1 ? tr('start.primary') : ''}
                </option>
              ))}
            </Select>
          )}
          <RunnerSelect value={runner} onChange={setRunner} className="w-auto max-w-full min-w-40 flex-1 sm:flex-none" aria-label={tr('start.where')} />
          <RunAutonomySelect value={autonomy} onChange={setAutonomy} place={{ agentId: agent.id, ...(projectId ? { projectId } : {}) }} />
          {planServer && !decideOn && (
            <label
              className={cn('inline-flex h-control-md items-center gap-2 rounded-lg px-1 text-sm', planSupport.status === 'unsupported' && 'text-muted')}
              title={planSupport.status === 'unsupported' ? planSupport.reason : agent.planFirst ? tr('start.alwaysPlan') : tr('start.planHint')}
            >
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={planFirstOn && planSupport.status === 'supported'}
                disabled={Boolean(agent.planFirst) || planSupport.status === 'unsupported'}
                onChange={(e) => setPlanFirst(e.target.checked)}
              />
              {tr('start.planFirst')}
            </label>
          )}
          {resumeServer && (
            <label className="inline-flex h-control-md items-center gap-2 rounded-lg px-1 text-sm" title={tr('start.waitForMeHint')}>
              <input type="checkbox" className="size-4 accent-accent" checked={waitForMe} onChange={(e) => setWaitForMe(e.target.checked)} data-testid="start-wait-for-me" />
              {tr('start.waitForMe')}
            </label>
          )}
          {autonomy === 'full' ? (
            <HoldButton
              size="md"
              variant="primary"
              className="ml-auto"
              hint={tr('start.holdFull')}
              confirmLabel={tr('start.confirmFull')}
              loading={start.isPending}
              disabled={!prompt.trim() || decideInvalid}
              onConfirm={launch}
            >
              {tr('start.holdButton')}
            </HoldButton>
          ) : (
            <Button
              type="submit"
              variant="primary"
              className="ml-auto"
              icon={<Play className="size-4" />}
              loading={start.isPending}
              disabled={!prompt.trim() || decideInvalid}
              title={shortcutTooltip(tr('start.run'), 'mod+enter')}
            >
              {tr('start.run')}
            </Button>
          )}
        </div>
        {/* D65: the only default for where a run goes is the preferred device in Settings → Devices */}
        {!runner && (
          <p className="text-xs text-muted">
            {tr('start.whereHelp')} <RunnerSettingsLink />.
          </p>
        )}
        <ServerSandboxWarning target={runner ?? agent.runnerTarget} />
        <AgentNetworkSummary agent={agent} target={runner ?? agent.runnerTarget} />
      </form>
    </Card>
  );
}

function Details({ agent }: { agent: AgentDetails }) {
  const [showInstructions, setShowInstructions] = useState(false);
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
          <dt className="sr-only">{tr('details.model')}</dt>
          <dd>
            {agent.provider} · {agent.model}
          </dd>
        </div>
        <div className="flex items-start gap-2">
          {/* D60 (d1, PLQ-577): an agent names no device; it runs on a device of the person who pays */}
          <Laptop className="mt-0.5 size-4 text-muted" />
          <dt className="sr-only">{tr('details.where')}</dt>
          <dd>
            <span className="font-medium">{tr('details.payerDevice')}</span>
            <span className="block text-xs text-muted">{tr('details.payerDeviceHelp')}</span>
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
          <dt className="sr-only">{tr('details.whoCalls')}</dt>
          <dd>
            <span className="font-medium">{tr('details.whoCallsValue', { mode: INVOCATION_MODE_LABEL[(agent.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY).mode].toLowerCase() })}</span>
            <span className="block text-xs text-muted">{tr('details.commands')}</span>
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
        <p className="text-xs text-subtle">
          {agent.source === 'marketplace' ? tr('details.marketplace', { slug: agent.sourceSlug ?? '', version: agent.version }) : tr('details.own', { version: agent.version })}
        </p>
        {agent.instructions && (
          <div>
            <button type="button" className="text-sm font-medium text-accent-hover hover:underline dark:text-accent" onClick={() => setShowInstructions((s) => !s)}>
              {showInstructions ? tr('details.hideInstructions') : tr('details.showInstructions')}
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
 * The "Agent profile" block: the agent page's profile column (beside the runs on wide screens, below
 * them on narrow ones, D61), and the agent profile other screens show through the `profile.agent`
 * slot (the chat's profile dialog, PLQ-463).
 */
export function AgentProfileBlock({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  return (
    <>
      <Details agent={agent} />
      <AgentUsageCard agent={agent} />
      <AgentFeedbackCard agent={agent} canManage={canManage} />
      <AgentMemoryCard agentId={agent.id} />
      <AutonomyCard place={{ agentId: agent.id }} description={tr('autonomy.description')} />
      <AgentPermissionRulesCard agentId={agent.id} />
    </>
  );
}

/** D71: pin the agent's mascot tile to the top of the chat sidebar (or unpin it) */
function PinButton({ agentId }: { agentId: string }) {
  const pins = usePinnedAgents();
  const pinned = pins.isPinned(agentId);
  const label = pinAgentLabel(pinned);
  return (
    <Button variant="ghost" size="icon" aria-pressed={pinned} aria-label={label} title={label} onClick={() => pins.setPinned(agentId, !pinned)}>
      {pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
    </Button>
  );
}

export function AgentPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const navigate = useNavigate();
  const { data, isLoading, error } = useAgent(agentId);
  const { user, hasRole } = useSession();
  // PLQ-609: the run history follows the current project ("All projects", "No project")
  const scope = useProjectScope();
  const runs = useAgentRuns(agentId, scope.query);
  const toggle = useSetAgentDisabled();
  const setDisabled = (disabled: boolean) =>
    toggle.mutate(
      { agentId, disabled },
      {
        onSuccess: (a) => toast.success(disabled ? tr('page.disabled', { name: a.name }) : tr('page.enabled', { name: a.name })),
        onError: (err) => toast.error(disabled ? tr('page.disableFailed') : tr('page.enableFailed'), { description: (err as Error).message }),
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
  if (error || !agent) return <EmptyState className="h-full" icon={<Bot />} title={tr('page.notFound')} description={(error as Error | null)?.message ?? tr('page.maybeDeleted')} />;

  const pending = (approvals ?? []).filter((a) => a.agentId === agent.id);
  // the agent's own recent runs (unfiltered) are the fallback only while the list shows all projects
  const list = runs.data ?? (scope.scope === 'all' ? data.runs : []);
  const activeRunId = [...list, ...data.runs].find((r) => r.status === 'running' || r.status === 'blocked')?.id ?? null;
  const canManage = (agent.ownerId ?? agent.authorId) === user.id || hasRole('admin');

  return (
    <div className="flex h-full flex-col">
      {/* the page header pattern (flat, aligned with the content's max width); the live avatar is the mascot moment */}
      <div data-page-header className="w-full shrink-0">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
          <AgentAvatar agent={agent} size="lg" withStatus live runId={activeRunId} />
          {/* phones: the name keeps its room, the actions wrap to the next row */}
          <div className="min-w-[min(12rem,60%)] flex-1">
            <h1 className="truncate text-lg sm:text-xl">{agent.name}</h1>
            {agentStatus(agent) ? (
              <p className="flex text-sm text-fg">
                <StatusText status={agentStatus(agent)} until />
              </p>
            ) : (
              <p className="truncate text-sm text-muted">{agent.role || tr('agent')}</p>
            )}
          </div>
          {agent.disabledAt ? <Badge tone="danger">{tr('disabled')}</Badge> : <AgentStatusBadge status={agent.status} />}
          {canManage && !agent.disabledAt && (
            <Button variant="ghost" icon={<PowerOff className="size-4" />} loading={toggle.isPending} onClick={() => setDisabled(true)} title={tr('page.disableTitle')}>
              <span className="hidden sm:inline">{tr('page.disable')}</span>
            </Button>
          )}
          <PinButton agentId={agent.id} />
          <PublishButton
            kind="agent"
            slug={agent.slug}
            name={agent.name}
            disabledReason={agent.source === 'marketplace' ? tr('page.fromMarketplace') : undefined}
            build={() => agentPublishPayload(agent)}
          />
          <Button variant="outline" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/agents/$agentId/edit', params: { agentId: agent.id } })}>
            <span className="hidden sm:inline">{tr('edit')}</span>
          </Button>
        </div>
      </div>
      {agent.disabledAt && (
        <div role="status" className="flex flex-wrap items-center gap-3 border-b border-danger/30 bg-danger-soft/30 px-4 py-2.5 text-sm sm:px-6">
          <PowerOff className="size-4 shrink-0 text-danger" aria-hidden />
          <p className="min-w-0 flex-1">
            {tr('page.disabledSince', { when: relativeTime(agent.disabledAt) })}
            {!canManage && tr('page.ownerCanEnable')}
          </p>
          {canManage && (
            <Button size="sm" variant="primary" icon={<Power className="size-3.5" />} loading={toggle.isPending} onClick={() => setDisabled(false)}>
              {tr('page.enable')}
            </Button>
          )}
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-6xl gap-4 p-4 sm:p-6 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start">
          <div className="min-w-0 space-y-4">
            {pending.map((a) => (
              <ApprovalCard key={a.id} approval={a} />
            ))}
            <AgentProposals agent={agent} canManage={canManage} />
            {canManage && <AgentSetupCard agent={agent} onFirstTask={() => setTaskFocus((n) => n + 1)} />}
            <StartRun agent={agent} focusSignal={taskFocus} />
            <Card>
              <CardHeader
                title={tr('page.history')}
                description={list.length ? undefined : scope.scope === 'all' ? tr('page.noHistory') : tr('page.noHistoryInScope')}
                actions={<ProjectScopeSelect state={scope} />}
              />
              {list.length > 0 && (
                <ul className="divide-y divide-border">
                  {list.map((r) => (
                    <RunRow key={r.id} run={r} />
                  ))}
                </ul>
              )}
            </Card>
          </div>
          {/* the agent's profile (details, usage, feedback, memory, autonomy, permission rules): beside the runs on wide screens, below them otherwise (D61) */}
          <aside aria-labelledby="agent-profile-heading" className="min-w-0 space-y-4">
            <h2 id="agent-profile-heading" className="px-1 text-sm font-semibold text-muted">
              {tr('page.profile')}
            </h2>
            <AgentProfileBlock agent={agent} canManage={canManage} />
          </aside>
        </div>
      </div>
    </div>
  );
}
