import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { OrgRole } from '@hive/contracts';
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

const { decideAndReportError, useDecideAndReportAvailable } = await import('./start-flow');

afterEach(() => {
  cleanup();
  capability = true;
  role = 'member';
  setLocalePreference('pl');
});

describe('Decide and report on the agent start form (PLQ-561, D57; the form itself: app/decide-and-report.test.tsx)', () => {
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
});
