import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NoticeSlotProps } from '../../module-api';

const nav = vi.hoisted(() => ({ pathname: '/dashboard', searchStr: '', push: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { push: nav.push } }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: nav.pathname, searchStr: nav.searchStr } }),
}));

import { registerModuleSlots } from '@/lib/slots';
import { NoticeIsland } from './NoticeIsland';
import { clearNotices, getNoticeState, NOTICE_AUTO_DISMISS_MS, pushNotice } from './store';

function FakeReply({ notice, onResolved }: NoticeSlotProps) {
  if (notice.kind !== 'dm') return null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onResolved();
      }}
    >
      <label htmlFor="r">Odpowiedź</label>
      <input id="r" type="text" />
      <button type="submit">Wyślij</button>
    </form>
  );
}

beforeAll(() => {
  registerModuleSlots([{ id: 'fake', slots: { 'notice.actions': [{ id: 'reply', order: 1, component: FakeReply }] } }]);
});

afterEach(() => {
  cleanup();
  clearNotices();
  vi.useRealTimers();
  nav.pathname = '/dashboard';
  nav.searchStr = '';
  nav.push.mockReset();
});

const dm = { key: 'chat:m1', kind: 'dm' as const, title: 'Bartek pisze do Ciebie', body: 'Masz chwilę?', link: '/chat/c1?c=t1&message=m1', createdAt: '2026-11-28T10:00:00Z', sticky: false };
const approval = { key: 'run:r1', kind: 'approval' as const, title: 'Koder czeka na Twoją decyzję', body: 'git push', link: '/agents/runs/r1', createdAt: '2026-11-28T10:00:00Z', sticky: true };

const pill = () => screen.getByRole('button', { expanded: false, name: /Bartek pisze do Ciebie|Koder czeka/ });

describe('NoticeIsland', () => {
  it('shows a pill with the summary and announces the arrival once', () => {
    render(<NoticeIsland />);
    act(() => pushNotice(dm));
    expect(pill().textContent).toContain('Bartek pisze do Ciebie');
    expect(pill().textContent).toContain('Masz chwilę?');
    expect(screen.getByRole('status').textContent).toContain('Nowe powiadomienie: Bartek pisze do Ciebie. Masz chwilę?');
  });

  it('opens into a card on click, focuses the reply field and collapses on Esc', () => {
    render(<NoticeIsland />);
    act(() => pushNotice(dm));
    fireEvent.click(pill());
    const field = screen.getByLabelText('Odpowiedź');
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('button', { name: 'Otwórz' })).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByLabelText('Odpowiedź')).toBeNull();
    expect(document.activeElement).toBe(pill());
  });

  it('resolving the notice in place removes it', () => {
    render(<NoticeIsland />);
    act(() => pushNotice(dm));
    fireEvent.click(pill());
    fireEvent.click(screen.getByRole('button', { name: 'Wyślij' }));
    expect(getNoticeState().list).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Bartek/ })).toBeNull();
  });

  it('auto-dismisses messages, but never decisions', () => {
    vi.useFakeTimers();
    render(<NoticeIsland />);
    act(() => pushNotice(approval));
    act(() => vi.advanceTimersByTime(NOTICE_AUTO_DISMISS_MS * 3));
    expect(getNoticeState().list).toHaveLength(1);
    act(() => pushNotice(dm));
    act(() => vi.advanceTimersByTime(NOTICE_AUTO_DISMISS_MS + 10));
    expect(getNoticeState().list.map((n) => n.key)).toEqual(['run:r1']);
  });

  it('queues several notices with a count and cycles with the arrows', () => {
    render(<NoticeIsland />);
    act(() => pushNotice(approval));
    act(() => pushNotice(dm));
    expect(pill().textContent).toContain('2');
    fireEvent.click(pill());
    // the waiting decision keeps the stage; the message queues behind it
    expect(screen.getByText('Czeka na Ciebie')).toBeTruthy();
    expect(screen.getByText('1/2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Następne powiadomienie/ }));
    expect(screen.getByText('2/2')).toBeTruthy();
    expect(screen.queryByText('Czeka na Ciebie')).toBeNull();
  });

  it('„Otwórz” goes to the source and drops the notice', () => {
    render(<NoticeIsland />);
    act(() => pushNotice(approval));
    fireEvent.click(pill());
    fireEvent.click(screen.getByRole('button', { name: 'Otwórz' }));
    expect(nav.push).toHaveBeenCalledWith('/agents/runs/r1');
    expect(getNoticeState().list).toHaveLength(0);
  });

  it('never stays for the conversation tab already on screen', () => {
    nav.pathname = '/chat/c1';
    nav.searchStr = '?c=t1';
    render(<NoticeIsland />);
    act(() => pushNotice(dm));
    expect(getNoticeState().list).toHaveLength(0);
  });

  it('keeps a notice for another tab of the same DM', () => {
    nav.pathname = '/chat/c1';
    nav.searchStr = '?c=t2';
    render(<NoticeIsland />);
    act(() => pushNotice(dm));
    expect(getNoticeState().list).toHaveLength(1);
  });
});
