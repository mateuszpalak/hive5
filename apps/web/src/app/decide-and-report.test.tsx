import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_FLOW_BUDGET, longFlowSettingsSchema } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { checkDecideAndReport, decideAndReportDraft, DecideAndReportFields, planAnswer, type PlanContext } from './DecideAndReport';

/** PLQ-600 (PLQ-596 e1, D57): the one "Decide and report" form of the agent start and the workflows. */

const free: PlanContext = { locked: false, unsupported: false };
let last: ReturnType<typeof checkDecideAndReport> = { errors: {} };

/** the form's wiring: draft state, the check, the fields */
function Harness({ plan, disabled }: { plan?: PlanContext; disabled?: boolean }) {
  const [draft, setDraft] = useState(() => decideAndReportDraft());
  last = checkDecideAndReport(draft, plan);
  return <DecideAndReportFields draft={draft} onChange={setDraft} plan={plan} errors={last.errors} disabled={disabled} />;
}

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

const DEFAULTS = { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, toolApprovalPolicy: 'wait', planFirstAtStart: true, resumeAfterReset: false } as const;

describe('the shared "Decide and report" form', () => {
  it('is off by default and sends nothing (absent = ask)', () => {
    setLocalePreference('en');
    render(<Harness />);
    expect(screen.getByRole('switch', { name: 'Decide and report' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/stay with people/)).toBeTruthy();
    expect(screen.queryByText('Flow budget')).toBeNull();
    expect(last).toEqual({ errors: {} });
  });

  it('has the same defaults everywhere: the D57 budget and "plan first" on', () => {
    expect(decideAndReportDraft()).toEqual({
      on: false,
      budget: { maxUnreviewedDecisions: '20', maxRuns: '50', maxWindowSharePercent: '60', maxDurationHours: '24' },
      planFirst: true,
      toolApprovalPolicy: 'wait',
      resumeAfterReset: false,
    });
    expect(checkDecideAndReport({ ...decideAndReportDraft(), on: true }).settings).toEqual(DEFAULTS);
    // saved settings come back as they were (a workflow default)
    const saved = { ...DEFAULTS, budget: { ...DEFAULTS.budget, maxRuns: 7 }, planFirstAtStart: false, toolApprovalPolicy: 'refuse_after_15m', resumeAfterReset: true } as const;
    expect(decideAndReportDraft(saved).on).toBe(true);
    expect(checkDecideAndReport(decideAndReportDraft(saved)).settings).toEqual(saved);
  });

  it('pre-fills the budget, pre-answers the plan question with yes, then builds the payload', () => {
    setLocalePreference('en');
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect((screen.getByLabelText('Decisions nobody reviewed') as HTMLInputElement).value).toBe('20');
    expect((screen.getByLabelText('Agent runs') as HTMLInputElement).value).toBe('50');
    expect((screen.getByLabelText('Window share (%)') as HTMLInputElement).value).toBe('60');
    expect((screen.getByLabelText('Hours') as HTMLInputElement).value).toBe('24');
    expect((screen.getByLabelText('Tool approvals') as HTMLSelectElement).value).toBe('wait');
    expect((screen.getByLabelText('Yes, plan first') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText(/Resume after the limit renews/) as HTMLInputElement).checked).toBe(false);
    expect(last.settings).toEqual(DEFAULTS);

    fireEvent.click(screen.getByLabelText('No'));
    fireEvent.change(screen.getByLabelText('Tool approvals'), { target: { value: 'refuse_after_15m' } });
    fireEvent.click(screen.getByLabelText(/Resume after the limit renews/));
    expect(screen.getByText('Stop rules always wait for a person.')).toBeTruthy();
    expect(last.settings).toEqual({ ...DEFAULTS, toolApprovalPolicy: 'refuse_after_15m', planFirstAtStart: false, resumeAfterReset: true });
    // what the server parses (`longFlow` of an agent or a workflow start, the workflow default)
    expect(longFlowSettingsSchema.parse(last.settings)).toEqual(last.settings);
  });

  it('checks every budget limit against its bounds', () => {
    setLocalePreference('en');
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '169' } });
    fireEvent.change(screen.getByLabelText('Agent runs'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Decisions nobody reviewed'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Window share (%)'), { target: { value: '' } });
    expect(last.settings).toBeUndefined();
    expect(last.errors).toEqual({
      maxDurationHours: 'A whole number from 1 to 168',
      maxRuns: 'A whole number from 1 to 500',
      maxUnreviewedDecisions: 'A whole number from 1 to 200',
      maxWindowSharePercent: 'A whole number from 1 to 500',
    });
    expect(screen.getByLabelText('Hours').getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(screen.getByLabelText('Hours'), { target: { value: '168' } });
    fireEvent.change(screen.getByLabelText('Agent runs'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Decisions nobody reviewed'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Window share (%)'), { target: { value: '500' } });
    expect(last.settings).toMatchObject({ budget: { maxDurationHours: 168, maxRuns: 500, maxUnreviewedDecisions: 1, maxWindowSharePercent: 500 }, planFirstAtStart: true });
  });

  it('follows the agent: locked to yes when it always plans first, no when the provider cannot', () => {
    const draft = { ...decideAndReportDraft(), on: true };
    expect(planAnswer(draft)).toBe(true);
    expect(planAnswer({ ...draft, planFirst: false })).toBe(false);
    expect(planAnswer({ ...draft, planFirst: false }, { locked: true, unsupported: false })).toBe(true);
    expect(planAnswer(draft, { ...free, unsupported: true })).toBe(false);

    setLocalePreference('en');
    render(<Harness plan={{ locked: true, unsupported: false }} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect((screen.getByLabelText('Yes, plan first') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('No') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('This agent always presents a plan first.')).toBeTruthy();
    cleanup();
    render(<Harness plan={{ locked: false, unsupported: true }} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect((screen.getByLabelText('No') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Yes, plan first') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('This provider cannot present a plan first.')).toBeTruthy();
    expect(last.settings?.planFirstAtStart).toBe(false);
  });

  it('is read only when disabled', () => {
    setLocalePreference('en');
    render(<Harness disabled />);
    expect((screen.getByRole('switch', { name: 'Decide and report' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('speaks Polish', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decyduj i raportuj' }));
    expect(screen.getByText('Najpierw plan (jedno zatwierdzenie na starcie), potem bez zatrzymań?')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Odmów po 15 min i pracuj dalej' })).toBeTruthy();
    expect(screen.getByText(/Skrzynce/)).toBeTruthy();
    expect(screen.getByText(/agenty/)).toBeTruthy();
  });
});
