import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WsStatus } from '@/lib/ws';

const h = vi.hoisted(() => ({ status: 'open' as WsStatus, online: true, reconnect: vi.fn() }));

vi.mock('@/lib/hooks', () => ({ useWsStatus: () => h.status }));
vi.mock('@/lib/ws', () => ({ ws: { reconnectNow: h.reconnect } }));
vi.mock('./status-bar/data', () => ({ useBrowserOnline: () => h.online }));
vi.mock('@/platform', () => ({ platform: { serverUrl: () => 'https://hive.example.test' } }));

import { ConnectionBanner, CONNECTION_GRACE_MS, connectionDown, connectionHealthy } from './ConnectionBanner';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  h.status = 'open';
  h.online = true;
});

describe('connection banner (StatesSystem board)', () => {
  it('only a closed socket or an offline browser counts as down', () => {
    expect(connectionDown('closed', true)).toBe(true);
    expect(connectionDown('connecting', true)).toBe(false);
    expect(connectionDown('open', false)).toBe(true);
    expect(connectionHealthy('open', true)).toBe(true);
    expect(connectionHealthy('connecting', true)).toBe(false);
  });

  it('shows after the grace period, stays through reconnect attempts and goes away once connected', () => {
    vi.useFakeTimers();
    const { rerender } = render(<ConnectionBanner />);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    h.status = 'closed';
    rerender(<ConnectionBanner />);
    act(() => vi.advanceTimersByTime(CONNECTION_GRACE_MS - 1));
    expect(screen.queryByTestId('connection-banner')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId('connection-banner').textContent).toContain('hive.example.test');
    h.status = 'connecting';
    rerender(<ConnectionBanner />);
    expect(screen.getByTestId('connection-banner')).toBeTruthy();
    fireEvent.click(screen.getByRole('button'));
    expect(h.reconnect).toHaveBeenCalledOnce();
    h.status = 'open';
    rerender(<ConnectionBanner />);
    expect(screen.queryByTestId('connection-banner')).toBeNull();
  });

  it('a short blip never shows the banner', () => {
    vi.useFakeTimers();
    const { rerender } = render(<ConnectionBanner />);
    h.status = 'closed';
    rerender(<ConnectionBanner />);
    act(() => vi.advanceTimersByTime(1000));
    h.status = 'open';
    rerender(<ConnectionBanner />);
    act(() => vi.advanceTimersByTime(CONNECTION_GRACE_MS));
    expect(screen.queryByTestId('connection-banner')).toBeNull();
  });
});
