import type { Id, OnboardingState, Project, UserSettings } from '@hive/contracts';

/**
 * U7: "First steps": a slim bar on the Dashboard with the plush bee walking a new person through the five
 * things that make Hive5 useful. Every step ticks itself from real state; nothing is ticked by hand.
 */
export const ONBOARDING_STEPS = ['claude', 'agent', 'dm', 'team', 'repo'] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];

export interface OnboardingFacts {
  claudeConnected: boolean;
  agents: number;
  /** one of my DMs with an agent has messages */
  wroteToAgent: boolean;
  members: number;
  /** projects with a GitHub repository */
  repoProjects: number;
}

export interface OnboardingStep {
  id: OnboardingStepId;
  label: string;
  done: boolean;
}

const LABEL: Record<OnboardingStepId, string> = {
  claude: 'Połącz konto Claude',
  agent: 'Utwórz pierwszego agenta',
  dm: 'Napisz do agenta',
  team: 'Zaproś zespół',
  repo: 'Podłącz repozytorium',
};

export function onboardingSteps(f: OnboardingFacts): OnboardingStep[] {
  const done: Record<OnboardingStepId, boolean> = {
    claude: f.claudeConnected,
    agent: f.agents > 0,
    dm: f.wroteToAgent,
    team: f.members > 1,
    repo: f.repoProjects > 0,
  };
  return ONBOARDING_STEPS.map((id) => ({ id, label: LABEL[id], done: done[id] }));
}

/** The first step not done yet (steps can be done in any order; the bar suggests the earliest). */
export function currentStep(steps: OnboardingStep[]): OnboardingStep | null {
  return steps.find((s) => !s.done) ?? null;
}

/** New accounts see the bar for this long unless they hide it or finish; the account menu brings it back. */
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

/** The settings patch for this org's bar (UserSettings merge `onboarding` as a whole). */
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

/** The channel list holds only my conversations, so a DM with an agent that has messages is my own. */
export function wroteToAgent(channels: ChannelLike[], agents: { id: Id }[]): boolean {
  const ids = new Set(agents.map((a) => a.id));
  return channels.some((c) => c.kind === 'dm' && c.lastMessageAt !== null && (c.members ?? []).some((m) => m.kind === 'agent' && ids.has(m.id)));
}
