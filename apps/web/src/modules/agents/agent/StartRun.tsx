import { useEffect, useRef, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Hourglass, ListChecks } from 'lucide-react';
import { errorMessage, runEndOf } from '@hive/contracts';
import { checkDecideAndReport, decideAndReportDraft, DecideAndReportFields, decideAndReportMessages, RunnerSettingsLink, useRunnerDeviceList, useSession, type PlanContext } from '@/shell';
import { Button, ComposerField, Disclosure, HoldButton, ListSection, shortcutTooltip, toast } from '@/ui';
import { useAgentOptions, useStartRun } from '../api';
import { RunAutonomyChip, type RunAutonomyChoice } from '../autonomy';
import { WhereChips } from '../composer-context';
import { composerMessages } from '../composer.messages';
import { BarToggle } from '../composer-tools';
import { AgentNetworkSummary, useAgentNetworkException } from '../network';
import { providerPlanSupport } from '../plan-first';
import { profileMessages } from '../profile.messages';
import { decideAndReportError, useDecideAndReportAvailable } from '../start-flow';
import type { AgentDetails } from '../types';

const { t: tr } = profileMessages;

function OptionsTitle({ changed }: { changed: string[] }) {
  return (
    <span className="block text-small font-medium whitespace-normal text-muted">
      {tr('start.options')}
      {changed.length > 0 && <span className="font-normal text-ink">: {changed.join(' · ')}</span>}
    </span>
  );
}

export function StartRun({ agent, focusSignal = 0 }: { agent: AgentDetails; focusSignal?: number }) {
  const { project, settings, user } = useSession();
  const waitsByDefault = runEndOf(settings).mode === 'wait';
  const [waitForMe, setWaitForMe] = useState(waitsByDefault);
  const navigate = useNavigate();
  const start = useStartRun(agent.id);
  const [prompt, setPrompt] = useState('');
  const projectId = project?.id ?? '';
  const [runner, setRunner] = useState<string | null>(null);
  const ownDevices = (useRunnerDeviceList().data ?? []).filter((d) => !d.revokedAt && d.ownerId === user.id);
  const [planFirst, setPlanFirst] = useState(false);
  const providers = useAgentOptions().data?.providers;
  const planSupport = providerPlanSupport(providers, agent.provider);
  const providerName = providers?.find((p) => p.id === agent.provider)?.name ?? null;
  const planFirstOn = Boolean(agent.planFirst) || planFirst;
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
        ...(runner ? { runnerTarget: runner } : {}),
        ...(autonomy ? { autonomyLevel: autonomy } : {}),
        ...(!decideOn && planFirst && !agent.planFirst ? { planFirst: true } : {}),
        ...(decideOn && decideCheck.settings ? { longFlow: decideCheck.settings } : {}),
        ...(waitForMe ? { waitForMe: true } : {}),
      },
      {
        onSuccess: (run) => {
          setPrompt('');
          void navigate({ to: '/agents/runs/$runId', params: { runId: run.id } });
        },
        onError: (err) => {
          const refusal = decideOn ? decideAndReportError(err) : null;
          if (refusal) toast.error(refusal.title, { description: refusal.description });
          else toast.error(tr('start.failed'), { description: errorMessage(err) });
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
  const device = ownDevices.find((d) => `device:${d.id}` === runner);
  const networkException = useAgentNetworkException({ agent, project });
  const changed = [
    waitForMe ? tr('start.waitForMe') : waitsByDefault ? tr('start.doesNotWait') : null,
    runner ? tr(device?.online === false ? 'start.runsOnOffline' : 'start.runsOn', { name: device?.name ?? tr('start.chosenDevice') }) : null,
    decideInvalid ? decideAndReportMessages.t('invalid') : decideOn ? decideAndReportMessages.t('title') : null,
    networkException,
  ].filter((part): part is string => Boolean(part));
  const planAvailable = !decideOn && planSupport.status === 'supported';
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
              <span className="flex-1" aria-hidden />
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
        <Disclosure title={<OptionsTitle changed={changed} />}>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <BarToggle icon={<Hourglass />} label={tr('start.waitForMe')} on={waitForMe} title={tr('start.waitForMeHint')} testId="start-wait-for-me" onToggle={() => setWaitForMe((v) => !v)} />
              <WhereChips devices={ownDevices} runnerTarget={runner ?? undefined} onDevice={(target) => setRunner(target ?? null)} labelled />
            </div>
            {!runner && (
              <p className="text-xs text-muted">
                {tr('start.whereHelp')} <RunnerSettingsLink />.
              </p>
            )}
            {decideAvailable && <DecideAndReportFields draft={decide} onChange={setDecide} plan={planContext} errors={decideCheck.errors} />}
            <AgentNetworkSummary agent={agent} project={project} />
          </div>
        </Disclosure>
      </form>
    </ListSection>
  );
}
