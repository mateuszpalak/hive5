import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));
let handoffs: { status: string }[] = [];
vi.mock('./api', () => ({ useHandoffs: () => ({ data: handoffs }) }));

const { TeamLimitsLink } = await import('./TeamLimitsLink');

afterEach(() => {
  cleanup();
  handoffs = [];
});

describe('TeamLimitsLink (D59)', () => {
  it('links to /team without a badge when nothing waits for me', () => {
    handoffs = [{ status: 'done' }];
    render(<TeamLimitsLink />);
    expect(screen.getByRole('link').getAttribute('href')).toBe('/team');
    expect(screen.getByText('Limity zespołu')).toBeTruthy();
    expect(screen.queryByText('1')).toBeNull();
  });

  it('counts the pending requests on the link', () => {
    handoffs = [{ status: 'pending' }, { status: 'pending' }, { status: 'rejected' }];
    render(<TeamLimitsLink />);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('2 prośby czekają na Twoją decyzję')).toBeTruthy();
  });
});
