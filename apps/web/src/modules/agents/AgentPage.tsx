import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { Bot, Hourglass, Laptop, ListChecks, Pencil, Pin, PinOff, Play, Plug, Power, PowerOff, Server, ShieldCheck, Sparkles, UserCheck } from 'lucide-react';
import { DEFAULT_AGENT_INVOCATION_POLICY, runEndOf } from '@hive/contracts';
import {
  checkDecideAndReport,
  decideAndReportDraft,
  DecideAndReportFields,
  decideAndReportMessages,
  PublishButton,
  RunnerSettingsLink,
  runnerLabel,
  ServerSandboxWarning,
  useProjectRepos,
  useServerAgents,
  useRunnerDeviceList,
  useServerCapability,
  pinAgentLabel,
  usePinnedAgents,
  useSession,
  type PlanContext,
} from '@/shell';
import { Badge, Button, EmptyState, shortcutTooltip, HoldButton, ListEmpty, ListGroup, ListRow, ListSection, Markdown, Spinner, StatusText, agentStatus, toast } from '@/ui';
import { useAgent, useAgentOptions, useAgentRuns, useApprovals, useMarkSeen, useSetAgentDisabled, useStartRun } from './api';
import { AgentNetworkSummary } from './network';
import { providerPlanSupport } from './plan-first';
import { AgentUsageCard } from './UsagePanel';
import { AgentMemoryCard } from './AgentMemoryCard';
import { AgentPermissionRulesCard } from './permission-rules';
import { AutonomyCard, RunAutonomyChip, type RunAutonomyChoice } from './autonomy';
import { WhereRow } from './composer-context';
import { composerMessages } from './composer.messages';
import { BarToggle } from './composer-tools';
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

/** one run of the work history: a grouped-list row (D69) that opens the run page */
function RunRow({ run }: { run: AgentRunDetails }) {
  return (
    <ListRow
      to="/agents/runs/$runId"
      params={{ runId: run.id }}
      title={runTitle(run)}
      description={
        <>
          <span className="tabular-nums">
            {relativeTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
          </span>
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
        </>
      }
      meta={
        <>
          <RunnerBadge run={run} />
          <RunStatusBadge status={run.status} />
        </>
      }
    />
  );
}

function StartRun({ agent, focusSignal = 0 }: { agent: AgentDetails; /** bumped to put the cursor in the prompt (setup checklist "First task") */ focusSignal?: number }) {
  const { project, settings, user } = useSession();
  // PLQ-617 (D67 b1): "Wait for me" for this run; the person's default from Settings → Agents
  const resumeServer = useServerCapability('run-resume-window') === true;
  const [waitForMe, setWaitForMe] = useState(() => runEndOf(settings).mode === 'wait');
  const navigate = useNavigate();
  const start = useStartRun(agent.id);
  const [prompt, setPrompt] = useState('');
  // the run goes to the project chosen in the top bar (D36); "All projects" there = a run without a project
  const projectId = project?.id ?? '';
  const [runner, setRunner] = useState<string | null>(null);
  // PLQ-453 (D36): the repository the run works in (a git worktree); empty = the agent's own directory
  const repoServer = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(repoServer && projectId ? projectId : null);
  const [repoId, setRepoId] = useState('');
  const repoValue = repos.some((r) => r.id === repoId) ? repoId : '';
  // D84: my own devices for the "where" row (I pay for the run, D60 c1)
  const ownDevices = (useRunnerDeviceList().data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const serverAgents = useServerAgents();
  const shellRunnerServer = tr('start.server');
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
  const runButton =
    autonomy === 'full' ? (
      <HoldButton
        size="md"
        variant="primary"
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
        icon={<Play className="size-4" />}
        loading={start.isPending}
        disabled={!prompt.trim() || decideInvalid}
        title={shortcutTooltip(tr('start.run'), 'mod+enter')}
      >
        {tr('start.run')}
      </Button>
    );
  const planAvailable = planServer && !decideOn && planSupport.status === 'supported';
  // D84: the start field looks like the chat composer (D82, D83): where it runs above, the field,
  // a bar under it with "Plan", "Wait for me", the level of this run, the model and "Run"
  return (
    <ListSection title={tr('start.title')} description={providerName ? tr('start.description', { provider: providerName }) : tr('start.descriptionAi')}>
      <form
        aria-label={tr('start.title')}
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div>
          <div className="mb-1 flex min-w-0 items-center gap-0.5 overflow-x-auto px-1.5" data-testid="start-where">
            <WhereRow
              project={project ?? { name: tr('start.noProject') }}
              repos={repos}
              repoId={repoValue || undefined}
              onRepo={(id) => setRepoId(id ?? '')}
              devices={ownDevices}
              runnerTarget={runner ?? undefined}
              onDevice={(target) => setRunner(target ?? null)}
              server={serverAgents || runner === 'server' ? { label: shellRunnerServer } : null}
            />
          </div>
          <div className="rounded-4xl border border-border bg-surface p-[7px] transition-[border-color,box-shadow] duration-150 focus-within:border-border-strong focus-within:ring-[3px] focus-within:ring-ring/15 hover:border-border-strong">
            <textarea
              ref={promptRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                  return;
                }
                // D82: ⇧Tab switches "Plan" for this run, as in the chat composer
                if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && planAvailable && !agent.planFirst) {
                  e.preventDefault();
                  setPlanFirst((v) => !v);
                }
              }}
              placeholder={tr('start.placeholder', { name: agent.name })}
              aria-label={tr('start.label')}
              rows={3}
              className="max-h-[min(20rem,45dvh)] min-h-20 w-full resize-none bg-transparent px-2.5 pt-1.5 text-[15px] leading-6 text-fg caret-ring outline-none placeholder:text-subtle pointer-coarse:text-base"
            />
            <div className="flex flex-wrap items-center gap-1" data-testid="start-bar">
              {planServer && !decideOn && planSupport.status === 'supported' && (
                <BarToggle
                  icon={<ListChecks />}
                  label={composerMessages.t('plan')}
                  on={planFirstOn}
                  fixed={Boolean(agent.planFirst)}
                  title={agent.planFirst ? tr('start.alwaysPlan') : tr('start.planHint')}
                  keys={composerMessages.t('planShortcut')}
                  testId="start-plan"
                  onToggle={() => setPlanFirst((v) => !v)}
                />
              )}
              {resumeServer && (
                <BarToggle icon={<Hourglass />} label={tr('start.waitForMe')} on={waitForMe} title={tr('start.waitForMeHint')} testId="start-wait-for-me" onToggle={() => setWaitForMe((v) => !v)} />
              )}
              <div className="ml-auto flex min-w-0 items-center gap-1">
                <RunAutonomyChip value={autonomy} onChange={setAutonomy} place={{ agentId: agent.id, ...(projectId ? { projectId } : {}) }} />
                {agent.model && (
                  <span className="hidden max-w-40 truncate px-2 text-xs text-muted sm:inline" title={agent.model}>
                    {agent.model}
                  </span>
                )}
                {runButton}
              </div>
            </div>
          </div>
          {/* D65: the only default for where a run goes is the preferred device in Settings → Devices */}
          {!runner && (
            <p className="mt-1.5 px-2 text-xs text-muted">
              {tr('start.whereHelp')} <RunnerSettingsLink />.
            </p>
          )}
        </div>
        {decideAvailable && <DecideAndReportFields draft={decide} onChange={setDecide} plan={planContext} errors={decideCheck.errors} />}
        <ServerSandboxWarning target={runner ?? agent.runnerTarget} />
        <AgentNetworkSummary agent={agent} target={runner ?? agent.runnerTarget} project={project} />
      </form>
    </ListSection>
  );
}

/** one fact of the "About" list: a muted icon, the value (13 px, medium) and an optional hint */
function Fact({ icon, term, children, hint }: { icon: ReactNode; term: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-h-12 items-start gap-3 px-4 py-2.5">
      <span className="mt-0.5 shrink-0 text-muted [&>svg]:size-4" aria-hidden>
        {icon}
      </span>
      <dt className="sr-only">{term}</dt>
      <dd className="min-w-0 flex-1">
        <div className="text-sm font-medium text-fg">{children}</div>
        {hint && <div className="text-xs text-pretty text-muted">{hint}</div>}
      </dd>
    </div>
  );
}

/** "About": the description, traits and persona, then the agent's facts as one grouped list (D69) */
function AboutSection({ agent }: { agent: AgentDetails }) {
  const [showInstructions, setShowInstructions] = useState(false);
  return (
    <ListSection title={tr('details.title')}>
      {(agent.description || agent.persona || agent.traits.length > 0) && (
        <div className="space-y-2 text-sm">
          {agent.description && <p className="text-pretty text-muted">{agent.description}</p>}
          {agent.persona && <p className="text-pretty italic">{agent.persona}</p>}
          {agent.traits.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {agent.traits.map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </div>
          )}
        </div>
      )}
      <dl data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
        <Fact icon={<Sparkles />} term={tr('details.model')}>
          {agent.provider} · {agent.model}
        </Fact>
        {/* D60 (d1, PLQ-577): an agent names no device; it runs on a device of the person who pays */}
        <Fact icon={<Laptop />} term={tr('details.where')} hint={tr('details.payerDeviceHelp')}>
          {tr('details.payerDevice')}
        </Fact>
        <Fact icon={<ShieldCheck />} term={tr('details.permissions')} hint={PERMISSIONS[agent.permissions].description}>
          {PERMISSIONS[agent.permissions].label}
        </Fact>
        <Fact icon={<UserCheck />} term={tr('details.whoCalls')} hint={tr('details.commands')}>
          {tr('details.whoCallsValue', { mode: INVOCATION_MODE_LABEL[(agent.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY).mode].toLowerCase() })}
        </Fact>
        {agent.skills.length > 0 && (
          <Fact icon={<Sparkles />} term={tr('details.skills')}>
            <span className="flex flex-wrap gap-1 font-normal">
              {agent.skills.map((s) => (
                <Badge key={s}>{s}</Badge>
              ))}
            </span>
          </Fact>
        )}
        {agent.apps.length > 0 && (
          <Fact icon={<Plug />} term={tr('details.apps')}>
            <span className="flex flex-wrap gap-1 font-normal">
              {agent.apps.map((s) => (
                <Badge key={s}>{s}</Badge>
              ))}
            </span>
          </Fact>
        )}
      </dl>
      <AgentSetupResume agent={agent} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-xs text-subtle">
          {agent.source === 'marketplace' ? tr('details.marketplace', { slug: agent.sourceSlug ?? '', version: agent.version }) : tr('details.own', { version: agent.version })}
        </p>
        {agent.instructions && (
          <Button size="sm" variant="ghost" aria-expanded={showInstructions} onClick={() => setShowInstructions((s) => !s)}>
            {showInstructions ? tr('details.hideInstructions') : tr('details.showInstructions')}
          </Button>
        )}
      </div>
      {agent.instructions && showInstructions && (
        <div className="max-h-96 overflow-y-auto rounded-xl bg-fill p-4 text-sm scrollbar-thin">
          <Markdown>{agent.instructions}</Markdown>
        </div>
      )}
    </ListSection>
  );
}

/**
 * The "Agent profile" block: the agent page's profile column (beside the runs on wide screens, below
 * them on narrow ones, D61), and the agent profile other screens show through the `profile.agent`
 * slot (the chat's profile dialog, PLQ-463). Flat sections on the content plane (D69), like Settings.
 */
export function AgentProfileBlock({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  return (
    <div className="space-y-8">
      <AboutSection agent={agent} />
      <AutonomyCard place={{ agentId: agent.id }} description={tr('autonomy.description')} />
      <AgentPermissionRulesCard agentId={agent.id} />
      <AgentMemoryCard agentId={agent.id} />
      <AgentUsageCard agent={agent} />
      <AgentFeedbackCard agent={agent} canManage={canManage} />
    </div>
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
  const { user, hasRole, project } = useSession();
  // PLQ-609: the run history follows the project chosen in the top bar; "All projects" there shows every run
  const runs = useAgentRuns(agentId, project?.id);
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
  const list = runs.data ?? (project ? [] : data.runs);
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
            <h1 className="truncate text-lg font-semibold sm:text-xl">{agent.name}</h1>
            <p className="truncate text-sm text-muted">{agent.role || tr('agent')}</p>
            {agentStatus(agent) && (
              <p className="flex text-sm text-fg">
                <StatusText status={agentStatus(agent)} until />
              </p>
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
      <div className="flex-1 overflow-y-auto">
        {/* turned off: a neutral well with the state in words (D15: no tinted band), aligned with the content */}
        {agent.disabledAt && (
          <div className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl bg-fill px-4 py-2.5 text-sm">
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
          </div>
        )}
        <div className="mx-auto grid w-full max-w-6xl gap-8 p-4 sm:p-6 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start xl:gap-10">
          <div className="min-w-0 space-y-8">
            {(pending.length > 0 || canManage) && (
              <div className="space-y-4 empty:hidden">
                {pending.map((a) => (
                  <ApprovalCard key={a.id} approval={a} />
                ))}
                <AgentProposals agent={agent} canManage={canManage} />
                {canManage && <AgentSetupCard agent={agent} onFirstTask={() => setTaskFocus((n) => n + 1)} />}
              </div>
            )}
            <StartRun agent={agent} focusSignal={taskFocus} />
            <ListSection title={tr('page.history')} description={project ? tr('page.historyInProject', { name: project.name }) : tr('page.historyAll')}>
              {list.length > 0 ? (
                <ListGroup aria-label={tr('page.history')}>
                  {list.map((r) => (
                    <RunRow key={r.id} run={r} />
                  ))}
                </ListGroup>
              ) : (
                <ListEmpty>{project ? tr('page.noHistoryInProject', { name: project.name }) : tr('page.noHistory')}</ListEmpty>
              )}
            </ListSection>
          </div>
          {/* the agent's profile (about, autonomy, permission rules, memory, usage, feedback): beside the runs on wide screens, below them otherwise (D61) */}
          <aside aria-labelledby="agent-profile-heading" className="min-w-0 space-y-4">
            <h2 id="agent-profile-heading" className="sr-only">
              {tr('page.profile')}
            </h2>
            <AgentProfileBlock agent={agent} canManage={canManage} />
          </aside>
        </div>
      </div>
    </div>
  );
}
