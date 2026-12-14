import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AgentStateCard } from './AgentStateCard';
import { Badge } from './Badge';
import { Banner } from './Banner';
import { EmptyState } from './EmptyState';
import { ErrorState, errorDetail } from './ErrorState';
import { SkeletonList } from './Skeleton';
import { Toaster, toast } from './Toast';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('<EmptyState> (v2 empty pattern, D113)', () => {
  it('is a quiet icon tile, one sentence, the actions and a hint, without plush art', () => {
    const { container } = render(
      <EmptyState
        icon={<svg data-testid="icon" />}
        title="Add your first agent"
        description="Start from a template."
        action={<button type="button">Browse</button>}
        hint="The Guide is always here to help."
      />,
    );
    const tile = screen.getByTestId('icon').parentElement!;
    expect(tile.className).toContain('border-line-strong');
    expect(tile.className).toContain('text-muted');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Add your first agent' })).toBeTruthy();
    expect(screen.getByText('The Guide is always here to help.').className).toContain('text-subtle');
  });
});

describe('<ErrorState>', () => {
  it('says what failed, shows the status as a mono detail and offers one way forward', () => {
    const onRetry = vi.fn();
    const err = Object.assign(new Error('Board missing'), { status: 500, code: 'internal' });
    render(<ErrorState title="Couldn’t load the board" error={err} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Board missing')).toBeTruthy();
    expect(screen.getByText('500 · internal').className).toContain('font-mono');
    fireEvent.click(screen.getByRole('button', { name: /Spróbuj ponownie|Try again/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('has no detail for a plain value', () => {
    expect(errorDetail('nope')).toBeNull();
    expect(errorDetail(new Error('x'))).toBeNull();
  });
});

describe('<SkeletonList>', () => {
  it('shows nothing for the first 300 ms, then the rows', () => {
    vi.useFakeTimers();
    render(<SkeletonList rows={3} />);
    const box = screen.getByTestId('skeleton-list');
    expect(box.getAttribute('aria-busy')).toBe('true');
    expect(box.querySelectorAll('[data-skeleton]')).toHaveLength(0);
    act(() => vi.advanceTimersByTime(300));
    expect(box.querySelectorAll('[data-skeleton]').length).toBeGreaterThan(3);
  });
});

describe('<AgentStateCard> (agent can’t run, D9)', () => {
  it('says why, shows the meter and the actions on a neutral card', () => {
    const { container } = render(
      <AgentStateCard
        chip={<Badge tone="danger">Didn’t start</Badge>}
        title="Your 5-hour limit is used up"
        meter={{ label: '5-hour window · 100%', detail: 'resets 22:40', percent: 100, tone: 'danger' }}
        actions={<button type="button">Hand off…</button>}
      >
        Agents never run on someone else’s account by themselves.
      </AgentStateCard>,
    );
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.getByText('Your 5-hour limit is used up')).toBeTruthy();
    expect(container.querySelector('[data-agent-state-meter="danger"] .bg-danger')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hand off…' })).toBeTruthy();
    const card = container.querySelector('[data-agent-state-card] > div')!;
    expect(card.className).toContain('border-line-strong');
    expect(card.className).not.toMatch(/bg-(danger|waiting)/);
  });
});

describe('<Banner>', () => {
  it('sits on the raised plane with a hairline and carries one action', () => {
    render(<Banner tone="danger" title="No connection" action={<button type="button">Retry now</button>} />);
    const banner = screen.getByRole('status');
    expect(banner.className).toContain('bg-raised');
    expect(banner.className).toContain('border-line');
    expect(screen.getByRole('button', { name: 'Retry now' })).toBeTruthy();
  });
});

describe('toast (v2)', () => {
  it('is an island-surface card with an inline action link', () => {
    const onClick = vi.fn();
    render(<Toaster />);
    act(() => {
      toast.success('Task created from the conversation', { action: { label: 'Open', onClick } });
    });
    const card = document.querySelector('[data-toast="success"]')!;
    expect(card.className).toContain('bg-island');
    expect(card.className).toContain('shadow-float');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});
