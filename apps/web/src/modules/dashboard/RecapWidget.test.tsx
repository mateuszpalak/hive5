import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { DashboardData } from '@hive/contracts';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ org: { id: 'org-1' } }) }));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }) }));

const { RecapWidget } = await import('./RecapWidget');

const now = '2026-12-29T10:00:00.000Z';
const before = '2026-12-29T09:00:00.000Z';
const blocked = { key: 'b', kind: 'workflow_blocked', title: 'Brak urządzenia', link: '/b', createdAt: before, ref: {} };
const mention = { key: 'm', kind: 'mention', title: 'Bartek wspomina o Tobie', link: '/m', createdAt: before, ref: {} };
const failed = { key: 'agent_run:1', kind: 'agent_finished', title: 'Tech Planner: błąd', link: '/r', at: before, status: 'failed' };

const recap = (data: object, waitingShownElsewhere: boolean) =>
  render(<RecapWidget data={{ generatedAt: now, decisions: [], activity: [], ...data } as unknown as DashboardData} settings={{}} waitingShownElsewhere={waitingShownElsewhere} onSave={vi.fn()} />);

afterEach(cleanup);

describe('Since you left does not repeat Needs you (PLQ-946)', () => {
  it('leaves out what waits, and keeps messages and errors', () => {
    recap({ decisions: [blocked, mention], activity: [failed] }, true);
    expect(screen.queryByText('Brak urządzenia')).toBeNull();
    expect(screen.getByText('Bartek wspomina o Tobie')).toBeTruthy();
    expect(screen.getByText('Tech Planner: błąd')).toBeTruthy();
  });

  it('keeps what waits when Needs you is hidden', () => {
    recap({ decisions: [blocked] }, false);
    expect(screen.getByText('Brak urządzenia')).toBeTruthy();
  });

  it('does not claim that nothing is new when something new waits', () => {
    recap({ decisions: [blocked] }, true);
    expect(screen.getByText('Nic nowego poza tym, co czeka na Ciebie.')).toBeTruthy();
  });
});
