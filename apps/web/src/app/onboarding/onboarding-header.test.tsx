import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { OnboardingFlowStep } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { OnboardingHeader, StepPills } from './OnboardingHeader';

beforeEach(() => setLocalePreference('en'));
afterEach(cleanup);

const plan: OnboardingFlowStep[] = ['welcome', 'project', 'device', 'team', 'done'];

describe('onboarding progress', () => {
  it('numbers the pills the way the header counts: welcome and done carry no number', () => {
    render(
      <>
        <OnboardingHeader plan={plan} index={1} finishing={false} finishLater={null} />
        <StepPills plan={plan} index={1} skipped={[]} />
      </>,
    );
    expect(screen.getAllByText('Step 1 of 3').length).toBeGreaterThan(0);
    const pills = screen.getAllByRole('listitem').filter((li) => li.querySelector('.font-mono') !== null || li.textContent?.match(/Welcome|Done/));
    const numbers = pills.map((li) => li.querySelector('.font-mono')?.textContent ?? '');
    expect(numbers.filter(Boolean)).toEqual(['1', '2', '3']);
    const current = screen.getAllByText((_, el) => el?.getAttribute('aria-current') === 'step' && el.tagName === 'SPAN');
    expect(current[0]?.textContent).toMatch(/^1/);
  });
});
