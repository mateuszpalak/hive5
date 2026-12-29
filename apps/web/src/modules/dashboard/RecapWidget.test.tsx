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

const recap = (data: object, decisionsShownElsewhere: boolean) =>
  render(
    <RecapWidget data={{ generatedAt: now, decisions: [], activity: [], ...data } as unknown as DashboardData} settings={{}} decisionsShownElsewhere={decisionsShownElsewhere} onSave={vi.fn()} />,
  );

afterEach(cleanup);

describe('Since you left does not repeat what the page lists above (PLQ-946, PLQ-964)', () => {
  it('leaves out what waits and the unanswered messages, and keeps errors', () => {
    recap({ decisions: [blocked, mention], activity: [failed] }, true);
    expect(screen.queryByText('Brak urządzenia')).toBeNull();
    expect(screen.queryByText('Bartek wspomina o Tobie')).toBeNull();
    expect(screen.getByText('Tech Planner: błąd')).toBeTruthy();
  });

  it('keeps both when Needs you is hidden', () => {
    recap({ decisions: [blocked, mention] }, false);
    expect(screen.getByText('Bartek wspomina o Tobie')).toBeTruthy();
    expect(screen.getByText('Brak urządzenia')).toBeTruthy();
  });

  it('does not claim that nothing is new when something new waits', () => {
    recap({ decisions: [blocked] }, true);
    expect(screen.getByText('Nic nowego poza tym, co czeka na Ciebie, i wiadomościami bez odpowiedzi.')).toBeTruthy();
  });
});
