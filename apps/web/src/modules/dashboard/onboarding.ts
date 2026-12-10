import type { Id, OnboardingState, Project, UserSettings } from '@hive/contracts';
import { dashboardMessages } from './messages';

export const ONBOARDING_STEPS = ['claude', 'agent', 'dm', 'team', 'repo'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingFacts {
  claudeConnected: boolean;
  agents: number;
  wroteToAgent: boolean;
  members: number;
  repoProjects: number;
}

export interface OnboardingStep {
  id: OnboardingStepId;
  label: string;
  done: boolean;
}

export function onboardingSteps(f: OnboardingFacts): OnboardingStep[] {
  const done: Record<OnboardingStepId, boolean> = {
    claude: f.claudeConnected,
    agent: f.agents > 0,
    dm: f.wroteToAgent,
    team: f.members > 1,
    repo: f.repoProjects > 0,
  };
  return ONBOARDING_STEPS.map((id) => ({ id, label: dashboardMessages.t(`onboarding.step.${id}`), done: done[id] }));
}

export function currentStep(steps: OnboardingStep[]): OnboardingStep | null {
  return steps.find((s) => !s.done) ?? null;
}

export const ONBOARDING_WINDOW_DAYS = 30;

export function onboardingStateOf(settings: UserSettings, orgId: Id): OnboardingState {
  return settings.onboarding?.[orgId] ?? {};
}

export function shouldShowOnboarding(input: { state: OnboardingState; userCreatedAt: string; complete: boolean; now?: Date }): boolean {
  const { state, complete } = input;
  if (state.dismissed) return false;
  if (state.resumed) return true;
  if (complete) return false;
  const created = Date.parse(input.userCreatedAt);
  if (!Number.isFinite(created)) return false;
  return (input.now ?? new Date()).getTime() - created < ONBOARDING_WINDOW_DAYS * 86_400_000;
}

export function onboardingPatch(settings: UserSettings, orgId: Id, state: OnboardingState): { onboarding: Record<Id, OnboardingState> } {
  return { onboarding: { ...(settings.onboarding ?? {}), [orgId]: state } };
}

export function repoProjects(projects: Pick<Project, 'settings'>[]): number {
  return projects.filter((p) => typeof p.settings?.githubRepo === 'string' && p.settings.githubRepo.trim() !== '').length;
}

interface ChannelLike {
  kind: string;
  lastMessageAt: string | null;
  members?: { kind: string; id: Id }[];
}

export function wroteToAgent(channels: ChannelLike[], agents: { id: Id }[]): boolean {
  const ids = new Set(agents.map((a) => a.id));
  return channels.some((c) => c.kind === 'dm' && c.lastMessageAt !== null && (c.members ?? []).some((m) => m.kind === 'agent' && ids.has(m.id)));
}
