import { roleAtLeast, type OnboardingFlowStep, type OrgRole, type SkippableOnboardingStep } from '@hive/contracts';

/**
 * D76: which steps of the first-run onboarding a person sees. Pure, so the rules are tested without
 * rendering; `OnboardingPage` freezes the plan once its facts have loaded, so finishing a step does not
 * make the progress jump.
 */

/** What the app shows instead of the shell: the whole flow, only the project step, a spinner, or nothing. */
export type OnboardingGate = 'flow' | 'project' | 'loading' | null;

export interface OnboardingGateInput {
  /** `UserSettings.onboardingFlow` has no `completedAt` (onboardingFlowPending) */
  pending: boolean;
  /** the org's project list has loaded */
  projectsReady: boolean;
  /** active projects of the org */
  projectCount: number;
}

/**
 * - A person who has not finished the flow gets the flow (a spinner while the projects load).
 * - Everybody else gets only the project step when the org has no project left (everything was
 *   archived or deleted): the same step, so "no project" never reaches the shell. While the projects
 *   load, the shell shows (no spinner for the common case).
 */
export function onboardingGate(input: OnboardingGateInput): OnboardingGate {
  if (input.pending) return input.projectsReady ? 'flow' : 'loading';
  if (input.projectsReady && input.projectCount === 0) return 'project';
  return null;
}

/** How the project step looks: a form to create one, or a list to pick from (with "New project"). */
export type ProjectStepMode = 'create' | 'pick';

export function projectStepMode(projectCount: number): ProjectStepMode {
  return projectCount > 0 ? 'pick' : 'create';
}

export interface OnboardingPlanInput {
  mode: 'flow' | 'project';
  role: OrgRole;
  /** the person's current project is one of the org's active projects */
  hasCurrentProject: boolean;
  /** a module fills the step's slot (and its server module answers) */
  available: Record<'device' | 'ai' | 'agents', boolean>;
  /** the step's work is already done: a device of my own, Claude connected, the org has agents, the team has more people or pending invites */
  done: Record<SkippableOnboardingStep, boolean>;
}

/**
 * - `project` mode (no project left, flow already finished): only the project step.
 * - The flow: Welcome, then Project unless my current project is set, then the device, AI account and
 *   first agents when their module is there and the work is not done yet, Invite the team for admins
 *   and owners whose team has nobody else yet, then Done.
 * - The device comes before the AI account: the Claude login lives on the device that runs the
 *   agents (D60), so the AI step can show that device's login.
 */
export function planOnboarding(input: OnboardingPlanInput): OnboardingFlowStep[] {
  if (input.mode === 'project') return ['project'];
  const steps: OnboardingFlowStep[] = ['welcome'];
  if (!input.hasCurrentProject) steps.push('project');
  for (const step of ['device', 'ai', 'agents'] as const) if (input.available[step] && !input.done[step]) steps.push(step);
  if (roleAtLeast(input.role, 'admin') && !input.done.team) steps.push('team');
  steps.push('done');
  return steps;
}

/** Steps that offer "Skip"; the project step never does (D76). */
export function canSkip(step: OnboardingFlowStep): step is SkippableOnboardingStep {
  return step === 'device' || step === 'ai' || step === 'agents' || step === 'team';
}

/**
 * "Skip the rest": allowed once the project requirement is met, i.e. from any step after the project
 * step (or when the plan has none). Returns the skippable steps from `index` on, which are recorded as skipped.
 */
export function skipRest(steps: readonly OnboardingFlowStep[], index: number): SkippableOnboardingStep[] | null {
  const projectAt = steps.indexOf('project');
  if (projectAt >= index) return null;
  return steps.slice(index).filter(canSkip);
}

/** The position shown in the progress ("Step 2 of 5"): Welcome and Done frame the flow and are not counted. */
export function progressOf(steps: readonly OnboardingFlowStep[], index: number): { current: number; total: number } {
  const counted: readonly OnboardingFlowStep[] = steps.filter((s) => s !== 'welcome' && s !== 'done');
  const step = steps[index];
  const at = step ? counted.indexOf(step) : -1;
  return { current: at < 0 ? (step === 'done' ? counted.length : 0) : at + 1, total: counted.length };
}
