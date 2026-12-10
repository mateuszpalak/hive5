import { z } from 'zod';
import type { IsoDate } from './primitives.ts';
import type { UserSettings } from './user-settings.ts';

export const ONBOARDING_FLOW_VERSION = 1;

export const ONBOARDING_FLOW_STEPS = ['welcome', 'project', 'device', 'ai', 'agents', 'team', 'done'] as const;
export type OnboardingFlowStep = (typeof ONBOARDING_FLOW_STEPS)[number];

export const SKIPPABLE_ONBOARDING_STEPS = ['device', 'ai', 'agents', 'team'] as const satisfies readonly OnboardingFlowStep[];
export type SkippableOnboardingStep = (typeof SKIPPABLE_ONBOARDING_STEPS)[number];

export interface OnboardingFlowState {
  version: number;
  completedAt?: IsoDate;
  skipped?: SkippableOnboardingStep[];
  existing?: boolean;
  reopenedAt?: IsoDate;
}

const isoDate = z.string().min(1).max(40);

export const onboardingFlowSchema = z.strictObject({
  version: z.number().int().min(1).max(1000),
  completedAt: isoDate.optional(),
  skipped: z.array(z.enum(SKIPPABLE_ONBOARDING_STEPS)).max(SKIPPABLE_ONBOARDING_STEPS.length).optional(),
  existing: z.boolean().optional(),
  reopenedAt: isoDate.optional(),
});

export function onboardingFlowOf(settings: UserSettings): OnboardingFlowState | null {
  const parsed = onboardingFlowSchema.safeParse(settings.onboardingFlow);
  return parsed.success ? parsed.data : null;
}

export function onboardingFlowPending(settings: UserSettings): boolean {
  return !onboardingFlowOf(settings)?.completedAt;
}

export function completeOnboardingFlowPatch(skipped: readonly SkippableOnboardingStep[], now: Date = new Date()): { onboardingFlow: OnboardingFlowState } {
  const unique = SKIPPABLE_ONBOARDING_STEPS.filter((s) => skipped.includes(s));
  return { onboardingFlow: { version: ONBOARDING_FLOW_VERSION, completedAt: now.toISOString(), ...(unique.length ? { skipped: unique } : {}) } };
}

export function reopenOnboardingFlowPatch(now: Date = new Date()): { onboardingFlow: OnboardingFlowState } {
  return { onboardingFlow: { version: ONBOARDING_FLOW_VERSION, reopenedAt: now.toISOString() } };
}
