import { z } from 'zod';
import type { IsoDate, UserSettings } from './domain.ts';

/**
 * D76: the first-run onboarding, a full-screen stepped flow shown once per person right after their
 * first sign-in. Every person ends it with a project; the other steps can be skipped.
 *
 * Stored per person in `UserSettings.onboardingFlow` (not per org: the flow is about the person; the
 * project step runs again in any org that has no project left). `UserSettings.onboarding` is the
 * older Dashboard "First steps" bar (U7, per org) and is a different thing.
 */
export const ONBOARDING_FLOW_VERSION = 1;

/** The steps in order. `welcome` and `done` frame the flow; `project` is the only one that cannot be skipped. */
export const ONBOARDING_FLOW_STEPS = ['welcome', 'project', 'device', 'ai', 'agents', 'team', 'done'] as const;
export type OnboardingFlowStep = (typeof ONBOARDING_FLOW_STEPS)[number];

/** Steps a person may skip (everything between welcome and done except the project). */
export const SKIPPABLE_ONBOARDING_STEPS = ['device', 'ai', 'agents', 'team'] as const satisfies readonly OnboardingFlowStep[];
export type SkippableOnboardingStep = (typeof SKIPPABLE_ONBOARDING_STEPS)[number];

export interface OnboardingFlowState {
  /** the flow version the person went through (ONBOARDING_FLOW_VERSION when it was written) */
  version: number;
  /** set when the person finished the flow; absent = the flow is shown */
  completedAt?: IsoDate;
  /** the steps the person skipped (the Dashboard bar and the Done summary point at them) */
  skipped?: SkippableOnboardingStep[];
  /** set by migration 034 for every account that existed before D76: they never see the flow */
  existing?: boolean;
  /** "Run the setup again" (Settings, the Dashboard bar): when the person reopened a finished flow */
  reopenedAt?: IsoDate;
}

const isoDate = z.string().min(1).max(40);

/** What `PATCH /api/me/settings` accepts for `onboardingFlow` (null removes it). */
export const onboardingFlowSchema = z.strictObject({
  version: z.number().int().min(1).max(1000),
  completedAt: isoDate.optional(),
  skipped: z.array(z.enum(SKIPPABLE_ONBOARDING_STEPS)).max(SKIPPABLE_ONBOARDING_STEPS.length).optional(),
  existing: z.boolean().optional(),
  reopenedAt: isoDate.optional(),
});

/** The stored state, or null when it is missing or not readable. */
export function onboardingFlowOf(settings: UserSettings): OnboardingFlowState | null {
  const parsed = onboardingFlowSchema.safeParse(settings.onboardingFlow);
  return parsed.success ? parsed.data : null;
}

/**
 * True while the person has not finished the flow. Accounts from before D76 carry
 * `{ existing: true, completedAt }` from migration 034, so only people who signed in for the first
 * time after it (or reopened it) see the flow.
 */
export function onboardingFlowPending(settings: UserSettings): boolean {
  return !onboardingFlowOf(settings)?.completedAt;
}

/** The settings patch that finishes the flow. */
export function completeOnboardingFlowPatch(skipped: readonly SkippableOnboardingStep[], now: Date = new Date()): { onboardingFlow: OnboardingFlowState } {
  const unique = SKIPPABLE_ONBOARDING_STEPS.filter((s) => skipped.includes(s));
  return { onboardingFlow: { version: ONBOARDING_FLOW_VERSION, completedAt: now.toISOString(), ...(unique.length ? { skipped: unique } : {}) } };
}

/** The settings patch of "Run the setup again": the flow shows once more, the earlier skips are forgotten. */
export function reopenOnboardingFlowPatch(now: Date = new Date()): { onboardingFlow: OnboardingFlowState } {
  return { onboardingFlow: { version: ONBOARDING_FLOW_VERSION, reopenedAt: now.toISOString() } };
}
