import { roleAtLeast, type OnboardingFlowStep, type OrgRole, type SkippableOnboardingStep } from '@hive/contracts';

export type OnboardingGate = 'flow' | 'project' | 'loading' | null;

export interface OnboardingGateInput {
  pending: boolean;
  projectsReady: boolean;
  projectCount: number;
}

export function onboardingGate(input: OnboardingGateInput): OnboardingGate {
  if (input.pending) return input.projectsReady ? 'flow' : 'loading';
  if (input.projectsReady && input.projectCount === 0) return 'project';
  return null;
}

export type ProjectStepMode = 'create' | 'pick';

export function projectStepMode(projectCount: number): ProjectStepMode {
  return projectCount > 0 ? 'pick' : 'create';
}

export interface OnboardingPlanInput {
  mode: 'flow' | 'project';
  role: OrgRole;
  hasCurrentProject: boolean;
  available: Record<'device' | 'ai' | 'agents', boolean>;
  done: Record<SkippableOnboardingStep, boolean>;
}

export function planOnboarding(input: OnboardingPlanInput): OnboardingFlowStep[] {
  if (input.mode === 'project') return ['project'];
  const steps: OnboardingFlowStep[] = ['welcome'];
  if (!input.hasCurrentProject) steps.push('project');
  for (const step of ['device', 'ai', 'agents'] as const) if (input.available[step] && !input.done[step]) steps.push(step);
  if (roleAtLeast(input.role, 'admin') && !input.done.team) steps.push('team');
  steps.push('done');
  return steps;
}

export function canSkip(step: OnboardingFlowStep): step is SkippableOnboardingStep {
  return step === 'device' || step === 'ai' || step === 'agents' || step === 'team';
}

export function skipRest(steps: readonly OnboardingFlowStep[], index: number): SkippableOnboardingStep[] | null {
  const projectAt = steps.indexOf('project');
  if (projectAt >= index) return null;
  return steps.slice(index).filter(canSkip);
}

export function progressOf(steps: readonly OnboardingFlowStep[], index: number): { current: number; total: number } {
  const counted: readonly OnboardingFlowStep[] = steps.filter((s) => s !== 'welcome' && s !== 'done');
  const step = steps[index];
  const at = step ? counted.indexOf(step) : -1;
  return { current: at < 0 ? (step === 'done' ? counted.length : 0) : at + 1, total: counted.length };
}
