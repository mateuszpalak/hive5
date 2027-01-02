import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { CircleCheck, Copy, Laptop, MessageSquare, Plug, RotateCcw, Sparkles, UserPlus, Users, X } from 'lucide-react';
import { orgMembersResponseSchema, openedDmResponseSchema, reopenOnboardingFlowPatch, type Id, errorMessage } from '@hive/contracts';
import { agentTeamTemplate, api, coreKeys, openNewAgent, useAgentList, useChatChannels, useDeviceSetup, useProviderConnected, useSession, type DeviceSetup } from '@/shell';
import { Avatar, Button, cn, toast, copyWithToast } from '@/ui';
import { currentStep, onboardingPatch, onboardingStateOf, onboardingSteps, repoProjects, shouldShowOnboarding, wroteToAgent, type OnboardingStep, type OnboardingStepId } from './onboarding';
import './onboarding.css';
import { dashboardMessages } from './messages';
import { setupMessages } from './setup.messages';

const productTeam = () => agentTeamTemplate('product');

const says = (step: OnboardingStepId | 'done' | 'serverReady') => setupMessages.t(`says.${step}`);

function useOnboardingFacts(device: DeviceSetup) {
  const { org, projects } = useSession();
  const claude = useProviderConnected('claude');
  const agents = useAgentList();
  const channels = useChatChannels();
  const members = useQuery({ queryKey: coreKeys.members(org.id), staleTime: 60_000, queryFn: () => api.get(`/api/orgs/${org.id}/members`, orgMembersResponseSchema) });
  const loading = device.loading || claude.isLoading || agents.isLoading || channels.isLoading || members.isLoading;
  const list = agents.data ?? [];
  return {
    loading,
    agents: list,
    steps: onboardingSteps({
      hasDevice: device.hasDevice,
      claudeConnected: claude.connected === true,
      agents: list.filter((a) => !a.builtIn).length,
      wroteToAgent: wroteToAgent(channels.data ?? [], list),
      members: members.data?.members.length ?? 1,
      repoProjects: repoProjects(projects),
    }),
  };
}

function CardAction({ label, title = label, icon, onClick }: { label: string; title?: string; icon: ReactNode; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={title} onClick={onClick}>
      {icon}
    </Button>
  );
}

export function SetupCard() {
  const { t } = setupMessages.useT();
  const { org, user, settings, updateSettings } = useSession();
  const device = useDeviceSetup();
  const state = onboardingStateOf(settings, org.id);
  const { loading, steps, agents } = useOnboardingFacts(device);
  const current = currentStep(steps);
  const doneCount = steps.filter((s) => s.done).length;
  const firstSteps = !loading && shouldShowOnboarding({ state, userCreatedAt: user.createdAt, complete: current === null });
  const hop = useHopOnProgress(doneCount, firstSteps);
  const target = agents.find((a) => settings.agentSetup?.[a.id]) ?? agents[0] ?? null;
  if (loading) return null;
  if (!firstSteps) return <DeviceOnlyCard device={device} />;

  const hide = () => {
    void updateSettings(onboardingPatch(settings, org.id, { dismissed: true })).catch((err: unknown) => toast.error(t('hideFailed'), { description: errorMessage(err) }));
    if (device.hasDevice === false) device.hide();
    if (current) toast(t('hidden'), { description: t('hiddenHint') });
  };
  const rerun = () => void updateSettings(reopenOnboardingFlowPatch()).catch((err: unknown) => toast.error(errorMessage(err)));
  const saying = current?.id === 'device' && device.serverJustInstalled ? 'serverReady' : (current?.id ?? 'done');

  return (
    <section aria-label={t('label')} className="@container card-quiet" data-testid="setup-card">
      <CardHead
        lead={
          <span key={hop} className={cn('shrink-0', hop > 0 && 'onboarding-hop')}>
            <Avatar kind="agent" name="Guide" slug="hive5-guide" size="md" />
          </span>
        }
        title={
          <>
            {current ? t('title') : t('allDone')} <span className="font-normal text-muted tabular-nums">{t('progress', { done: doneCount, total: steps.length })}</span>
          </>
        }
        text={says(saying)}
        actions={current ? <StepActions step={current.id} target={target} device={device} /> : <Button onClick={hide}>{t('close')}</Button>}
        corner={
          <>
            <CardAction label={t('rerun')} icon={<RotateCcw className="size-4" />} onClick={rerun} />
            <CardAction label={t('hide')} title={t('hideTitle')} icon={<X className="size-4" />} onClick={hide} />
          </>
        }
      />
      {device.hostSteps}
      <ol aria-label={t('steps')} className="flex items-stretch gap-1 overflow-x-auto border-t border-border-faint px-1.5 py-1 scrollbar-thin">
        {steps.map((s, i) => (
          <StepItem key={s.id} step={s} index={i} current={s.id === current?.id} firstAgent={target} />
        ))}
      </ol>
    </section>
  );
}

function DeviceOnlyCard({ device }: { device: DeviceSetup }) {
  const { t } = setupMessages.useT();
  if (!device.needed && !device.hostSteps) return null;
  return (
    <section aria-label={t('deviceTitle')} className="@container card-quiet" data-testid="setup-card">
      {device.needed && (
        <CardHead
          lead={<Laptop className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
          title={t('deviceTitle')}
          text={says(device.serverJustInstalled ? 'serverReady' : 'device')}
          actions={device.actions}
          corner={<CardAction label={t('deviceHide')} icon={<X className="size-4" />} onClick={device.hide} />}
        />
      )}
      {device.hostSteps}
    </section>
  );
}

function CardHead({ lead, title, text, actions, corner }: { lead: ReactNode; title: ReactNode; text: string; actions: ReactNode; corner: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 @4xl:flex-nowrap">
      <div className="flex min-w-0 flex-1 basis-full items-start gap-3 @4xl:basis-0">
        {lead}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-small text-pretty text-muted" aria-live="polite">
            {text}
          </p>
        </div>
        <div className="flex shrink-0 items-center @4xl:hidden">{corner}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2 @4xl:shrink-0">{actions}</div>
      <div className="hidden shrink-0 items-center @4xl:flex">{corner}</div>
    </div>
  );
}

function useHopOnProgress(done: number, visible: boolean): number {
  const prev = useRef<number | null>(null);
  const [hop, setHop] = useState(0);
  useEffect(() => {
    if (!visible) return;
    if (prev.current !== null && done > prev.current) setHop((n) => n + 1);
    prev.current = done;
  }, [done, visible]);
  return hop;
}

function useGo() {
  const router = useRouter();
  return (to: string) => router.history.push(to);
}

function useOpenDm() {
  const go = useGo();
  return async (agentId: Id) => {
    try {
      const { channel } = await api.post('/api/chat/dms', { members: [{ kind: 'agent', id: agentId }] }, openedDmResponseSchema);
      go(`/chat/${channel.id}`);
    } catch (err) {
      toast.error(setupMessages.t('openFailed'), { description: errorMessage(err) });
    }
  };
}

const STEP_LINK: Partial<Record<OnboardingStepId, string>> = {
  device: '/settings?tab=devices',
  claude: '/settings?tab=ai-accounts',
  team: '/settings?tab=org',
  repo: '/settings?tab=projects',
};

function StepItem({ step, index, current, firstAgent }: { step: OnboardingStep; index: number; current: boolean; firstAgent: { id: Id } | null }) {
  const { t } = setupMessages.useT();
  const go = useGo();
  const openDm = useOpenDm();
  const open = () => {
    const team = productTeam();
    if (step.id === 'agent') openNewAgent(team ? { team: team.id } : {});
    else if (step.id === 'dm') void (firstAgent ? openDm(firstAgent.id) : go('/agents'));
    else go(STEP_LINK[step.id]!);
  };
  return (
    <li className={cn('min-w-0', current ? 'flex-[2_1_auto]' : 'flex-1 @max-4xl:flex-none')}>
      <button
        type="button"
        title={step.label}
        onClick={open}
        aria-current={current ? 'step' : undefined}
        className={cn(
          'flex h-control-sm w-full items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          current ? 'font-medium text-fg' : 'text-muted',
        )}
      >
        {step.done ? (
          <CircleCheck className="size-4 shrink-0 text-success" aria-hidden />
        ) : (
          <span
            className={cn('grid size-4 shrink-0 place-items-center rounded-full border text-2xs font-semibold tabular-nums', current ? 'border-fg/60 text-fg' : 'border-border-strong text-subtle')}
            aria-hidden
          >
            {index + 1}
          </span>
        )}
        <span className={cn('truncate', !current && '@max-4xl:sr-only')}>{step.label}</span>
        <span className="sr-only">{step.done ? t('stepDone') : current ? t('stepNow') : ''}</span>
      </button>
    </li>
  );
}

function StepActions({ step, target, device }: { step: OnboardingStepId; target: { id: Id; name: string } | null; device: DeviceSetup }): ReactNode {
  const { t } = setupMessages.useT();
  const go = useGo();
  const openDm = useOpenDm();
  const [opening, setOpening] = useState(false);
  switch (step) {
    case 'device':
      return device.actions;
    case 'claude':
      return (
        <Button size="sm" variant="primary" icon={<Sparkles className="size-4" />} onClick={() => go(STEP_LINK.claude!)}>
          {dashboardMessages.t('connectClaude')}
        </Button>
      );
    case 'agent': {
      const team = productTeam();
      return (
        <>
          <Button size="sm" variant="outline" onClick={() => openNewAgent()}>
            {t('oneAgent')}
          </Button>
          {team && (
            <Button size="sm" variant="primary" icon={<Users className="size-4" />} onClick={() => openNewAgent({ team: team.id })}>
              {team.name}
            </Button>
          )}
        </>
      );
    }
    case 'dm': {
      const first = target;
      if (!first) return null;
      const write = async () => {
        setOpening(true);
        await openDm(first.id);
        setOpening(false);
      };
      return (
        <Button size="sm" variant="primary" icon={<MessageSquare className="size-4" />} loading={opening} onClick={() => void write()}>
          {t('writeTo', { name: first.name })}
        </Button>
      );
    }
    case 'team':
      return (
        <>
          <Button size="sm" variant="outline" icon={<UserPlus className="size-4" />} onClick={() => go(STEP_LINK.team!)}>
            {t('members')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Copy className="size-4" />}
            onClick={() => void copyWithToast(window.location.origin, { copied: t('copied'), copiedDescription: t('copiedHint'), failedDescription: window.location.origin })}
          >
            {t('copyLink')}
          </Button>
        </>
      );
    case 'repo':
      return (
        <Button size="sm" variant="primary" icon={<Plug className="size-4" />} onClick={() => go(STEP_LINK.repo!)}>
          {t('connectRepo')}
        </Button>
      );
  }
}
