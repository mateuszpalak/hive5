import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { Bot, Hourglass, ListChecks, Power, PowerOff } from 'lucide-react';
import { DEFAULT_AGENT_INVOCATION_POLICY, runEndOf } from '@hive/contracts';
import {
  checkDecideAndReport,
  decideAndReportDraft,
  DecideAndReportFields,
  decideAndReportMessages,
  RunnerSettingsLink,
  ServerSandboxWarning,
  useProjectRepos,
  useServerAgents,
  useRunnerDeviceList,
  useBreadcrumbTail,
  useServerCapability,
  useSession,
  type PlanContext,
} from '@/shell';
import { Badge, Button, cn, ComposerField, EmptyState, shortcutTooltip, HoldButton, ListSection, Markdown, Spinner, toast } from '@/ui';
import { useAgent, useAgentOptions, useAgentRuns, useApprovals, useMarkSeen, useSetAgentDisabled, useStartRun } from './api';
import { AgentNetworkSummary } from './network';
import { providerPlanSupport } from './plan-first';
import { AgentUsageCard } from './UsagePanel';
import { AgentMemoryCard } from './AgentMemoryCard';
import { AgentPermissionRulesCard } from './permission-rules';
import { AutonomyCard, RunAutonomyChip, type RunAutonomyChoice } from './autonomy';
import { WhereChips } from './composer-context';
import { composerMessages } from './composer.messages';
import { BarToggle } from './composer-tools';
import { AgentFeedbackCard, AgentProposals } from './learning';
import { ApprovalCard } from './ApprovalCard';
import { AgentSetupCard, AgentSetupResume } from './AgentSetup';
import { INVOCATION_MODE_LABEL, PERMISSIONS, relativeTime } from './format';
import type { AgentDetails } from './types';
import { AgentHeader } from './agent/AgentHeader';
import { WorkHistory } from './agent/WorkHistory';
import { profileMessages } from './profile.messages';
import { decideAndReportError, useDecideAndReportAvailable } from './start-flow';

const { t: tr } = profileMessages;

function StartRun({ agent, focusSignal = 0 }: { agent: AgentDetails; focusSignal?: number }) {
  const { project, settings, user } = useSession();
  const resumeServer = useServerCapability('run-resume-window') === true;
  const [waitForMe, setWaitForMe] = useState(() => runEndOf(settings).mode === 'wait');
  const navigate = useNavigate();
  const start = useStartRun(agent.id);
  const [prompt, setPrompt] = useState('');
  const projectId = project?.id ?? '';
  const [runner, setRunner] = useState<string | null>(null);
  const repoServer = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(repoServer && projectId ? projectId : null);
  const [repoId, setRepoId] = useState('');
  const repoValue = repos.some((r) => r.id === repoId) ? repoId : '';
  const ownDevices = (useRunnerDeviceList().data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const serverAgents = useServerAgents();
  const shellRunnerServer = tr('start.server');
  const [planFirst, setPlanFirst] = useState(false);
  const providers = useAgentOptions().data?.providers;
  const planSupport = providerPlanSupport(providers, agent.provider);
  const providerName = providers?.find((p) => p.id === agent.provider)?.name ?? null;
  const planFirstOn = Boolean(agent.planFirst) || planFirst;
  const planServer = useServerCapability('plan-first') !== false;
  const decideAvailable = useDecideAndReportAvailable();
  const [decide, setDecide] = useState(() => decideAndReportDraft());
  const decideOn = decideAvailable && decide.on;
  const planContext: PlanContext = { locked: Boolean(agent.planFirst), unsupported: planSupport.status === 'unsupported' };
  const decideCheck = checkDecideAndReport({ ...decide, on: decideOn }, planContext);
  const decideInvalid = decideOn && !decideCheck.settings;
  const [autonomy, setAutonomy] = useState<RunAutonomyChoice>('');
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
  const submit = () => {
    if (autonomy === 'full') {
      toast.info(tr('start.holdHint'));
      return;
    }
    launch();
  };
  const canRun = Boolean(prompt.trim()) && !decideInvalid;
  const runButton =
    autonomy === 'full' ? (
      <HoldButton
        size="sm"
        variant="primary"
        hint={tr('start.holdFull')}
        confirmLabel={tr('start.confirmFull')}
        loading={start.isPending}
        disabled={!canRun}
        onConfirm={launch}
        className="shrink-0 rounded-full"
      >
        {tr('start.holdButton')}
      </HoldButton>
    ) : (
      <Button type="submit" variant="primary" size="sm" disabled={!canRun} loading={start.isPending} title={shortcutTooltip(tr('start.run'), 'mod+enter')} data-testid="start-run" className="shrink-0">
        {tr('start.run')}
      </Button>
    );
  const planAvailable = planServer && !decideOn && planSupport.status === 'supported';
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
          <ComposerField
            ref={promptRef}
            layout="bar"
            submitKey="mod-enter"
            value={prompt}
            onChange={setPrompt}
            onSubmit={submit}
            canSend={!decideInvalid}
            sending={start.isPending}
            sendLabel={tr('start.run')}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && planAvailable && !agent.planFirst) {
                e.preventDefault();
                setPlanFirst((v) => !v);
              }
            }}
            placeholder={tr('start.placeholder', { name: agent.name })}
            aria-label={tr('start.label')}
            className="max-h-[min(20rem,45dvh)] min-h-20"
            tools={
              <>
                {planAvailable && (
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
                <span className="flex-1" aria-hidden />
                <WhereChips
                  repos={repos}
                  repoId={repoValue || undefined}
                  onRepo={(id) => setRepoId(id ?? '')}
                  devices={ownDevices}
                  runnerTarget={runner ?? undefined}
                  onDevice={(target) => setRunner(target ?? null)}
                  server={serverAgents || runner === 'server' ? { label: shellRunnerServer } : null}
                  labelled
                />
                <RunAutonomyChip value={autonomy} onChange={setAutonomy} place={{ agentId: agent.id, ...(projectId ? { projectId } : {}) }} />
                {agent.model && (
                  <span className="hidden max-w-40 shrink-0 truncate px-2 text-xs text-muted sm:inline" title={agent.model}>
                    {agent.model}
                  </span>
                )}
              </>
            }
            send={runButton}
          />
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

function Fact({ term, children, hint }: { term: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex gap-2.5 py-1">
      <dt className="w-24 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 flex-1">
        <div className="text-ink">{children}</div>
        {hint && <div className="text-small text-pretty text-muted">{hint}</div>}
      </dd>
    </div>
  );
}

function AboutSection({ agent, besideHeader }: { agent: AgentDetails; besideHeader: boolean }) {
  const [showInstructions, setShowInstructions] = useState(false);
  return (
    <ListSection title={tr('details.title')}>
      {(agent.description || agent.persona || agent.traits.length > 0) && (
        <div className="space-y-2 text-sm">
          {agent.description && <p className={cn('text-pretty text-muted', besideHeader && 'xl:hidden')}>{agent.description}</p>}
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
      <dl className="text-sm">
        <Fact term={tr('details.model')}>
          {agent.provider} · {agent.model}
        </Fact>
        <Fact term={tr('details.where')} hint={tr('details.payerDeviceHelp')}>
          {tr('details.payerDevice')}
        </Fact>
        <Fact term={tr('details.permissions')} hint={PERMISSIONS[agent.permissions].description}>
          {PERMISSIONS[agent.permissions].label}
        </Fact>
        <Fact term={tr('details.whoCalls')} hint={tr('details.commands')}>
          {INVOCATION_MODE_LABEL[(agent.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY).mode]}
        </Fact>
        {agent.skills.length > 0 && (
          <Fact term={tr('details.skills')}>
            <span className="[overflow-wrap:anywhere]">
              <span className="font-mono tabular-nums">{agent.skills.length}</span> · {agent.skills.join(', ')}
            </span>
          </Fact>
        )}
        {agent.apps.length > 0 && (
          <Fact term={tr('details.apps')}>
            <span className="[overflow-wrap:anywhere]">{agent.apps.join(', ')}</span>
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

export function AgentProfileBlock({ agent, canManage, inspector = false }: { agent: AgentDetails; canManage: boolean; inspector?: boolean }) {
  return (
    <div className={inspector ? 'divide-y divide-line *:py-5 *:first:pt-0 *:last:pb-0' : 'space-y-8'}>
      <AboutSection agent={agent} besideHeader={inspector} />
      <AutonomyCard place={{ agentId: agent.id }} description={tr('autonomy.description')} compact={inspector} />
      <AgentPermissionRulesCard agentId={agent.id} />
      <AgentMemoryCard agentId={agent.id} />
      <AgentUsageCard agent={agent} />
      <AgentFeedbackCard agent={agent} canManage={canManage} />
    </div>
  );
}

export function AgentPage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const { data, isLoading, error } = useAgent(agentId);
  const { user, hasRole, project } = useSession();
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
  useBreadcrumbTail(agent?.name);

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
  const list = runs.data ?? (project ? [] : data.runs);
  const activeRunId = [...list, ...data.runs].find((r) => r.status === 'running' || r.status === 'blocked')?.id ?? null;
  const canManage = (agent.ownerId ?? agent.authorId) === user.id || hasRole('admin');

  return (
    <div className="flex h-full flex-col overflow-y-auto xl:overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <div className="min-w-0 xl:flex-1 xl:overflow-y-auto">
          <AgentHeader
            agent={agent}
            canManage={canManage}
            waiting={pending.length > 0 || agent.status === 'blocked'}
            activeRunId={activeRunId}
            busy={toggle.isPending}
            onToggle={(on) => setDisabled(!on)}
          />
          <div className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6 xl:px-8">
            {agent.disabledAt && (
              <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-line-strong px-3 py-2.5 text-sm">
                <PowerOff className="size-4 shrink-0 text-muted" aria-hidden />
                <p className="min-w-0 flex-1">
                  {tr('page.disabledSince', { when: relativeTime(agent.disabledAt) })}
                  {!canManage && tr('page.ownerCanEnable')}
                </p>
                {canManage && (
                  <Button size="sm" variant="secondary" icon={<Power className="size-3.5" />} loading={toggle.isPending} onClick={() => setDisabled(false)}>
                    {tr('page.enable')}
                  </Button>
                )}
              </div>
            )}
            {(pending.length > 0 || canManage) && (
              <div className="space-y-3 empty:hidden">
                {pending.map((a) => (
                  <ApprovalCard key={a.id} approval={a} />
                ))}
                <AgentProposals agent={agent} canManage={canManage} />
                {canManage && <AgentSetupCard agent={agent} onFirstTask={() => setTaskFocus((n) => n + 1)} />}
              </div>
            )}
            <StartRun agent={agent} focusSignal={taskFocus} />
            <WorkHistory runs={list} projectName={project?.name ?? null} />
          </div>
        </div>
        <aside aria-labelledby="agent-profile-heading" className="min-w-0 border-t border-line bg-panel p-4 sm:p-6 xl:w-80 xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:p-5">
          <h2 id="agent-profile-heading" className="sr-only">
            {tr('page.profile')}
          </h2>
          <div className="mx-auto w-full max-w-6xl xl:max-w-none">
            <AgentProfileBlock agent={agent} canManage={canManage} inspector />
          </div>
        </aside>
      </div>
    </div>
  );
}
