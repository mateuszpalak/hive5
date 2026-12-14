import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ProviderLimitWindow, TeamMemberLimits } from '@hive/contracts';

vi.mock('@tanstack/react-router', () => ({ Link: () => null, useRouter: () => ({ history: { push: vi.fn() } }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  HandoffDialog: () => null,
  RunnerField: () => null,
  useSession: () => ({ user: { id: 'me' } }),
  useTeamLimits: () => ({}),
  api: {},
  useOrg: () => ({}),
}));
vi.mock('./api', () => ({ HANDOFF_STATUS: {} }));

const { MemberRow } = await import('./MemberTable');
const { byFreeLimit } = await import('./HandoffDialog');
const { memberLimitState, memberWindows } = await import('./limits');

afterEach(cleanup);

const AT = '2026-11-29T10:00:00.000Z';
const w = (id: string, label: string, usedPercent: number | null): ProviderLimitWindow => ({ id, label, usedPercent, resetsAt: usedPercent === null ? null : '2026-11-29T15:00:00.000Z' });

function member(over: Partial<TeamMemberLimits> = {}): TeamMemberLimits {
  return {
    userId: '00000000-0000-4000-8000-000000000002',
    name: 'Bartek',
    email: 'bartek@example.com',
    avatarUrl: null,
    me: false,
    limits: null,
    fiveHour: null,
    sevenDay: null,
    available: null,
    acceptsRequests: true,
    autoAcceptsViewer: false,
    devices: [],
    online: false,
    ...over,
  };
}

describe('memberWindows', () => {
  it('shows every window of the reading, 5 h and week first', () => {
    const limits = {
      provider: 'claude',
      fetchedAt: AT,
      stale: false,
      windows: [w('seven_day_opus', 'Tydzień (Opus)', 5), w('seven_day', 'Tydzień (wszystkie modele)', 40), w('five_hour', 'Sesja (5 godzin)', 10)],
    };
    expect(memberWindows(member({ limits })).map((x) => x.id)).toEqual(['five_hour', 'seven_day', 'seven_day_opus']);
  });

  it('keeps 5 h and week as unknown without a reading', () => {
    expect(memberWindows(member()).map((x) => [x.id, x.usedPercent])).toEqual([
      ['five_hour', null],
      ['seven_day', null],
    ]);
  });
});

describe('memberLimitState', () => {
  it('flags exhausted and almost exhausted windows as a warning, unknown as neutral', () => {
    expect(memberLimitState([w('five_hour', '5 h', 100), w('seven_day', 'T', 10)])).toEqual({ label: 'Limit wyczerpany', tone: 'warning' });
    expect(memberLimitState([w('five_hour', '5 h', 85), w('seven_day', 'T', 10)])).toEqual({ label: 'Limit prawie wyczerpany', tone: 'warning' });
    expect(memberLimitState([w('five_hour', '5 h', null), w('seven_day', 'T', null)])).toEqual({ label: 'Limity nieznane', tone: 'neutral' });
    expect(memberLimitState([w('five_hour', '5 h', 30), w('seven_day', 'T', null)])).toBeNull();
  });
});

describe('MemberRow', () => {
  it('renders a used bar per window with reset time and a warning chip', () => {
    const limits = { provider: 'claude', fetchedAt: AT, stale: false, windows: [w('five_hour', 'Sesja (5 godzin)', 88), w('seven_day', 'Tydzień (wszystkie modele)', 30)] };
    const onAsk = vi.fn();
    render(
      <ul>
        <MemberRow m={member({ limits, fiveHour: { usedPercent: 88, resetsAt: null }, sevenDay: { usedPercent: 30, resetsAt: null } })} suggested onAsk={onAsk} />
      </ul>,
    );
    const row = screen.getByTestId('team-member');
    const bars = within(row).getAllByRole('progressbar');
    expect(bars.map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-valuenow')])).toEqual([
      ['Sesja (5 godzin)', '88'],
      ['Tydzień (wszystkie modele)', '30'],
    ]);
    expect(within(row).getByText('88% użyte')).toBeTruthy();
    expect(within(row).getAllByText(/odnowi się|już się odnowił/).length).toBeGreaterThan(0);
    expect(within(row).getByText('najwięcej wolnego · przyjmuje zlecenia')).toBeTruthy();
    const chip = within(row).getByText('Limit prawie wyczerpany');
    expect(chip.closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    fireEvent.click(within(row).getByRole('button', { name: /Zleć/ }));
    expect(onAsk).toHaveBeenCalled();
  });

  it('shows an unknown member as „Nieznane”, never as 0 %', () => {
    render(
      <ul>
        <MemberRow m={member({ acceptsRequests: false })} suggested={false} onAsk={() => {}} />
      </ul>,
    );
    expect(screen.getAllByText('Nieznane')).toHaveLength(2);
    expect(screen.queryByText(/0%/)).toBeNull();
    expect(screen.getByText('brak odczytu limitów')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Zleć/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('byFreeLimit', () => {
  it('puts people who accept requests first, then the most free limit, unknown last', () => {
    const list = [member({ name: 'A', available: null }), member({ name: 'B', available: 20 }), member({ name: 'C', available: 90, acceptsRequests: false }), member({ name: 'D', available: 70 })];
    expect(byFreeLimit(list).map((m) => m.name)).toEqual(['D', 'B', 'A', 'C']);
  });
});
