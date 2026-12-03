import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { DEFAULT_FLOW_BUDGET, longFlowSettingsSchema, type OrgRole } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { ApiError } from '@/lib/api';

let capability: boolean | null = true;
let role: OrgRole = 'member';
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ApiError: (await vi.importActual<{ ApiError: unknown }>('@/lib/api')).ApiError,
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1', name: 'Acme', role } }),
  useServerCapability: (name: string) => (name === 'decide-and-report' ? capability : true),
}));

const { checkDecideAndReport, DecideAndReportFields, decideAndReportError, initialDecideAndReportDraft, planAnswer, useDecideAndReportAvailable } = await import('./start-flow');
type Draft = ReturnType<typeof initialDecideAndReportDraft>;
type Plan = Parameters<typeof planAnswer>[1];

const free: Plan = { defaultOn: false, locked: false, unsupported: false };
let last: ReturnType<typeof checkDecideAndReport> = { errors: {} };

/** the form's wiring: draft state, the check, the fields */
function Harness({ plan = free }: { plan?: Plan }) {
  const [draft, setDraft] = useState(initialDecideAndReportDraft);
  last = checkDecideAndReport(draft, plan);
  return <DecideAndReportFields draft={draft} onChange={setDraft} plan={plan} errors={last.errors} />;
}

afterEach(() => {
  cleanup();
  capability = true;
  role = 'member';
  setLocalePreference('pl');
});

describe('Decide and report on the start form (PLQ-561, D57)', () => {
  it('is off by default and sends nothing (absent = ask)', () => {
    setLocalePreference('en');
    render(<Harness />);
    const sw = screen.getByRole('switch', { name: 'Decide and report' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/stay with people/)).toBeTruthy();
    expect(screen.queryByText('Flow budget')).toBeNull();
    expect(last).toEqual({ errors: {} });
  });

  it('pre-fills the D57 budget, waits for the plan answer, then builds the payload', () => {
    setLocalePreference('en');
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect((screen.getByLabelText('Decisions nobody reviewed') as HTMLInputElement).value).toBe(String(DEFAULT_FLOW_BUDGET.maxUnreviewedDecisions));
    expect((screen.getByLabelText('Agent runs') as HTMLInputElement).value).toBe('50');
    expect((screen.getByLabelText('Window share (%)') as HTMLInputElement).value).toBe('60');
    expect((screen.getByLabelText('Hours') as HTMLInputElement).value).toBe('24');
    expect((screen.getByLabelText('Tool approvals') as HTMLSelectElement).value).toBe('wait');
    expect((screen.getByLabelText(/Resume after the limit renews/) as HTMLInputElement).checked).toBe(false);
    // the plan question is required
    expect(screen.getByText('Answer this question to start in this mode.')).toBeTruthy();
    expect(last.settings).toBeUndefined();

    fireEvent.click(screen.getByLabelText('No'));
    fireEvent.change(screen.getByLabelText('Tool approvals'), { target: { value: 'refuse_after_15m' } });
    fireEvent.click(screen.getByLabelText(/Resume after the limit renews/));
    expect(screen.getByText('Stop rules always wait for a person.')).toBeTruthy();
    expect(last.errors).toEqual({});
    expect(last.settings).toEqual({
      mode: 'decide_and_report',
      budget: { maxUnreviewedDecisions: 20, maxRuns: 50, maxWindowSharePercent: 60, maxDurationHours: 24 },
      toolApprovalPolicy: 'refuse_after_15m',
      planFirstAtStart: false,
      resumeAfterReset: true,
    });
    // what the server parses (`startRunBodySchema.longFlow`)
    expect(longFlowSettingsSchema.parse(last.settings)).toEqual(last.settings);
  });

  it('checks every budget limit against its bounds', () => {
    setLocalePreference('en');
    render(<Harness plan={{ ...free, defaultOn: true }} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect(last.settings?.mode).toBe('decide_and_report');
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

  it('preselects "plan first" from the default, and locks it for an agent that always plans first', () => {
    const draft = { ...initialDecideAndReportDraft(), on: true } satisfies Draft;
    expect(planAnswer(draft, free)).toBeNull();
    expect(planAnswer(draft, { ...free, defaultOn: true })).toBe(true);
    expect(planAnswer({ ...draft, planFirst: false }, { ...free, defaultOn: true })).toBe(false);
    expect(planAnswer({ ...draft, planFirst: false }, { defaultOn: true, locked: true, unsupported: false })).toBe(true);
    expect(planAnswer({ ...draft, planFirst: true }, { ...free, unsupported: true })).toBeNull();

    setLocalePreference('en');
    render(<Harness plan={{ defaultOn: true, locked: true, unsupported: false }} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decide and report' }));
    expect((screen.getByLabelText('Yes, plan first') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('No') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('This agent always presents a plan first.')).toBeTruthy();
    expect(last.settings?.mode === 'decide_and_report' && last.settings.planFirstAtStart).toBe(true);
  });

  it('is shown only with the server capability to an org member (the payer of a run started by hand)', () => {
    expect(renderHook(() => useDecideAndReportAvailable()).result.current).toBe(true);
    role = 'admin';
    expect(renderHook(() => useDecideAndReportAvailable()).result.current).toBe(true);
    capability = false;
    expect(renderHook(() => useDecideAndReportAvailable()).result.current).toBe(false);
    capability = null;
    expect(renderHook(() => useDecideAndReportAvailable()).result.current).toBe(false);
  });

  it('turns the server refusals into clear messages', () => {
    setLocalePreference('en');
    expect(decideAndReportError(new ApiError(403, 'forbidden', 'Only the payer or an admin may switch it on'))).toEqual({
      title: 'Decide and report is not allowed here',
      description: 'Only the payer or an admin may switch it on',
    });
    expect(decideAndReportError(new ApiError(403, 'forbidden', ''))?.description).toMatch(/whose limit pays/);
    expect(decideAndReportError(new ApiError(400, 'validation_failed', ''))).toEqual({
      title: 'The server rejected the "Decide and report" settings',
      description: 'Check the budget and the plan first answer, then try again.',
    });
    expect(decideAndReportError(new ApiError(400, 'bad_request', 'Switching on "Decide and report" needs a flow budget'))?.description).toBe('Switching on "Decide and report" needs a flow budget');
    expect(decideAndReportError(new ApiError(500, 'unknown', 'boom'))).toBeNull();
    expect(decideAndReportError(new Error('offline'))).toBeNull();
  });

  it('speaks Polish', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch', { name: 'Decyduj i raportuj' }));
    expect(screen.getByText('Najpierw plan (jedno zatwierdzenie na starcie), potem bez zatrzymań?')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Odmów po 15 min i pracuj dalej' })).toBeTruthy();
    expect(screen.getByText(/Skrzynce/)).toBeTruthy();
  });
});
