import type { ReactNode } from 'react';
import { onboardingFlowPending } from '@hive/contracts';
import { FullPageSpinner } from '@/ui';
import { useSession } from '../session';
import { onboardingMessages } from './messages';
import { OnboardingPage } from './OnboardingPage';
import { onboardingGate } from './steps';

/**
 * D76: between the session and the shell. A person who has not finished the first-run onboarding gets
 * it instead of the shell; once finished, an org without any project gets only its project step, so
 * the shell always has a project to work in.
 */
export function OnboardingGate({ children }: { children: ReactNode }) {
  const { settings, projects, projectsReady } = useSession();
  const gate = onboardingGate({ pending: onboardingFlowPending(settings), projectsReady, projectCount: projects.length });
  if (gate === 'loading') return <FullPageSpinner label={onboardingMessages.t('label')} />;
  if (gate) return <OnboardingPage key={gate} mode={gate} />;
  return children;
}
