import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { CircleCheck, Copy, MessageSquare, Plug, Sparkles, UserPlus, Users, X } from 'lucide-react';
import { reopenOnboardingFlowPatch, type Id, type OrgMembersResponse } from '@hive/contracts';
import { api, coreKeys, useSession } from '@/shell';
import { Button, cn, DEFAULT_MASCOT, toast } from '@/ui';
/* eslint-disable hive/module-boundaries -- onboarding walks across modules (Claude account, agents, a first DM): until the web has a typed
   cross-module surface these reads and the "New agent" dialog are imported from the agents and chat modules (follow-up). */
import { useAgents, useProviderStatus } from '../agents/api';
import { openNewAgent, teamTemplate } from '../agents/team-templates';
import { useChannels } from '../chat/hooks';
/* eslint-enable hive/module-boundaries */
import { currentStep, onboardingPatch, onboardingStateOf, onboardingSteps, repoProjects, shouldShowOnboarding, wroteToAgent, type OnboardingStep, type OnboardingStepId } from './onboarding';
import './onboarding.css';
import { dashboardMessages } from './messages';

const PRODUCT_TEAM = teamTemplate('product');

/** What the bee says at each step. */
const says = (step: OnboardingStepId | 'done') => dashboardMessages.t(`onboarding.says.${step}`);

function useOnboardingFacts() {
  const { org, projects } = useSession();
  const claude = useProviderStatus('claude');
  const agents = useAgents();
  const channels = useChannels();
  const members = useQuery({ queryKey: coreKeys.members(org.id), staleTime: 60_000, queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`) });
  const loading = claude.isLoading || agents.isLoading || channels.isLoading || members.isLoading;
  const list = agents.data ?? [];
  return {
    loading,
    agents: list,
    steps: onboardingSteps({
      claudeConnected: claude.data?.connected === true,
      agents: list.length,
      wroteToAgent: wroteToAgent(channels.data ?? [], list),
      members: members.data?.members.length ?? 1,
      repoProjects: repoProjects(projects),
    }),
  };
}

/**
 * U7: the "First steps" bar at the top of the Dashboard. D76: it stays after the full-screen setup as
 * the short list of what is left (every step ticks itself from real state, so what the setup did is
 * already ticked) and can run the setup again.
 */
export function OnboardingBar() {
  const { t } = dashboardMessages.useT();
  const { org, user, settings, updateSettings } = useSession();
  const state = onboardingStateOf(settings, org.id);
  const { loading, steps, agents } = useOnboardingFacts();
  const current = currentStep(steps);
  const doneCount = steps.filter((s) => s.done).length;
  const visible = !loading && shouldShowOnboarding({ state, userCreatedAt: user.createdAt, complete: current === null });
  const hop = useHopOnProgress(doneCount, visible);
  // "Write to an agent" goes to an agent I created in the dialog, else the first one in the team
  const target = agents.find((a) => settings.agentSetup?.[a.id]) ?? agents[0] ?? null;
  if (!visible) return null;

  const hide = () => {
    void updateSettings(onboardingPatch(settings, org.id, { dismissed: true })).catch((err: unknown) => toast.error(t('onboarding.hideFailed'), { description: (err as Error).message }));
    if (current) toast(t('onboarding.hidden'), { description: t('onboarding.hiddenHint') });
  };

  return (
    // the quiet card (D70), like the agent setup checklist: the faint stroke, no fill, no shadow; a step's state is its check icon
    <section aria-label={t('onboarding.label')} className="card-quiet relative mb-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3 pr-12 pl-3 sm:flex-nowrap sm:gap-x-4 sm:pl-4">
        <img key={hop} src={DEFAULT_MASCOT} alt="" draggable={false} className={cn('size-10 shrink-0 object-contain select-none sm:size-12', hop > 0 && 'onboarding-hop')} />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">
            {current ? t('onboarding.title') : t('onboarding.allDone')}{' '}
            <span className="font-normal text-muted tabular-nums">{t('onboarding.progress', { done: doneCount, total: steps.length })}</span>
          </h2>
          <p className="text-sm text-pretty text-muted" aria-live="polite">
            {says(current?.id ?? 'done')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 max-sm:basis-full max-sm:pl-13">
          {current ? <StepActions step={current.id} target={target} /> : <Button onClick={hide}>{t('onboarding.close')}</Button>}
          {/* D76: the full-screen setup once more (the app shows it as soon as the setting is saved) */}
          <Button variant="ghost" onClick={() => void updateSettings(reopenOnboardingFlowPatch()).catch((err: unknown) => toast.error((err as Error).message))}>
            {t('onboarding.rerun')}
          </Button>
        </div>
        <Button variant="ghost" size="icon-sm" className="absolute top-2 right-2" aria-label={t('onboarding.hide')} title={t('onboarding.hideTitle')} onClick={hide}>
          <X className="size-4" />
        </Button>
      </div>
      <ol aria-label={t('onboarding.steps')} className="flex items-stretch gap-1 overflow-x-auto border-t border-border-faint px-1.5 py-1.5 scrollbar-thin">
        {steps.map((s, i) => (
          <StepItem key={s.id} step={s} index={i} current={s.id === current?.id} firstAgent={target} />
        ))}
      </ol>
    </section>
  );
}

/** The bee hops once each time a step ticks (not on first render; still under reduced motion). */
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

/** Open (or create) my DM with an agent and go there. */
function useOpenDm() {
  const go = useGo();
  return async (agentId: Id) => {
    try {
      const { channel } = await api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [{ kind: 'agent', id: agentId }] });
      go(`/chat/${channel.id}`);
    } catch (err) {
      toast.error(dashboardMessages.t('onboarding.openFailed'), { description: (err as Error).message });
    }
  };
}

const STEP_LINK: Partial<Record<OnboardingStepId, string>> = {
  claude: '/settings?tab=ai-accounts',
  team: '/settings?tab=org',
  repo: '/settings?tab=projects',
};

function StepItem({ step, index, current, firstAgent }: { step: OnboardingStep; index: number; current: boolean; firstAgent: { id: Id } | null }) {
  const { t } = dashboardMessages.useT();
  const go = useGo();
  const openDm = useOpenDm();
  const open = () => {
    if (step.id === 'agent') openNewAgent(PRODUCT_TEAM ? { team: PRODUCT_TEAM.id } : {});
    else if (step.id === 'dm') void (firstAgent ? openDm(firstAgent.id) : go('/agents'));
    else go(STEP_LINK[step.id]!);
  };
  return (
    <li className={cn('min-w-0', current ? 'flex-[2_1_auto]' : 'flex-1 max-sm:flex-none')}>
      <button
        type="button"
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
        <span className={cn('truncate', !current && 'max-sm:sr-only')}>{step.label}</span>
        <span className="sr-only">{step.done ? t('onboarding.stepDone') : current ? t('onboarding.stepNow') : ''}</span>
      </button>
    </li>
  );
}

function StepActions({ step, target }: { step: OnboardingStepId; target: { id: Id; name: string } | null }): ReactNode {
  const { t } = dashboardMessages.useT();
  const go = useGo();
  const openDm = useOpenDm();
  const [opening, setOpening] = useState(false);
  switch (step) {
    case 'claude':
      return (
        <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={() => go(STEP_LINK.claude!)}>
          {t('connectClaude')}
        </Button>
      );
    case 'agent':
      return (
        <>
          <Button variant="outline" onClick={() => openNewAgent()}>
            {t('onboarding.oneAgent')}
          </Button>
          {PRODUCT_TEAM && (
            <Button variant="primary" icon={<Users className="size-4" />} onClick={() => openNewAgent({ team: PRODUCT_TEAM.id })}>
              {PRODUCT_TEAM.name}
            </Button>
          )}
        </>
      );
    case 'dm': {
      const first = target;
      if (!first) return null;
      const write = async () => {
        setOpening(true);
        await openDm(first.id);
        setOpening(false);
      };
      return (
        <Button variant="primary" icon={<MessageSquare className="size-4" />} loading={opening} onClick={() => void write()}>
          {t('onboarding.writeTo', { name: first.name })}
        </Button>
      );
    }
    case 'team':
      return (
        <>
          <Button variant="outline" icon={<UserPlus className="size-4" />} onClick={() => go(STEP_LINK.team!)}>
            {t('onboarding.members')}
          </Button>
          <Button
            variant="primary"
            icon={<Copy className="size-4" />}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(window.location.origin)
                .then(() => toast.success(t('onboarding.copied'), { description: t('onboarding.copiedHint') }))
                .catch(() => toast.error(t('onboarding.copyFailed'), { description: window.location.origin }))
            }
          >
            {t('onboarding.copyLink')}
          </Button>
        </>
      );
    case 'repo':
      return (
        <Button variant="primary" icon={<Plug className="size-4" />} onClick={() => go(STEP_LINK.repo!)}>
          {t('onboarding.connectRepo')}
        </Button>
      );
  }
}
