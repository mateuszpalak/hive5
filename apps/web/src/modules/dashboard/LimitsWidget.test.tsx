import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const push = vi.fn();
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { push } }),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

import { LimitsWidget } from './LimitsWidget';

afterEach(() => {
  cleanup();
  push.mockReset();
});

const NOW = Date.parse('2026-11-26T10:00:00Z');

describe('LimitsWidget', () => {
  it('renders one used bar per window', () => {
    render(
      <LimitsWidget
        now={NOW}
        team={null}
        limits={{
          provider: 'claude',
          fetchedAt: new Date(NOW).toISOString(),
          stale: false,
          windows: [
            { id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent: 10, resetsAt: new Date(NOW + 3 * 3_600_000).toISOString() },
            { id: 'seven_day', label: 'Tydzień', usedPercent: 65, resetsAt: null },
          ],
        }}
      />,
    );
    const bars = screen.getAllByRole('progressbar');
    expect(bars.map((b) => b.getAttribute('aria-valuenow'))).toEqual(['10', '65']);
    expect(screen.getByText('odnowi się za 3 h')).toBeTruthy();
    expect(screen.getByText('Kończy się')).toBeTruthy();
  });

  it('says which device the limits came from', () => {
    render(
      <LimitsWidget
        now={NOW}
        team={null}
        limits={{
          provider: 'claude',
          fetchedAt: new Date(NOW - 12 * 60_000).toISOString(),
          stale: false,
          windows: [{ id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent: 10, resetsAt: null }],
          origin: { kind: 'device', deviceId: 'd1', deviceName: 'Ala MacBook' },
        }}
      />,
    );
    expect(screen.getByText(/^Z Twojego urządzenia Ala MacBook, /)).toBeTruthy();
  });

  it('without data is one line with its action, not a card with an explanation (PLQ-946)', () => {
    const { container } = render(<LimitsWidget now={NOW} team={{ visible: 1, available: null }} limits={null} />);
    expect(screen.getByText('Limity nieznane').querySelector('button')).toBeTruthy();
    expect(container.textContent).not.toContain('Twoje urządzenie');
    expect(container.querySelector('.border-line.rounded-lg')).toBeNull();
    expect(screen.getByText(/udostępnia/)).toBeTruthy();
  });

  it('keeps an empty state that leads to AI accounts', () => {
    render(<LimitsWidget now={NOW} team={null} limits={null} />);
    expect(screen.getByText('Limity nieznane')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Połącz konto Claude' }));
    expect(push).toHaveBeenCalledWith('/settings?tab=ai-accounts');
  });
});
