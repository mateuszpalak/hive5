import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MessageActionsSheet } from './MessageActionsSheet';
import { LONG_PRESS_MS, useLongPress } from './long-press';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Row({ onLongPress, onClick }: { onLongPress: () => void; onClick?: () => void }) {
  const handlers = useLongPress(onLongPress);
  return (
    <div data-testid="row" {...handlers} onClick={onClick}>
      <p>text</p>
      <a href="#x">link</a>
    </div>
  );
}

const touch = (x = 0, y = 0) => ({ pointerType: 'touch', isPrimary: true, clientX: x, clientY: y });

describe('long press on a message', () => {
  it('opens after the delay and swallows the click that follows', () => {
    vi.useFakeTimers();
    const onLongPress = vi.fn();
    const onClick = vi.fn();
    render(<Row onLongPress={onLongPress} onClick={onClick} />);
    const text = screen.getByText('text');
    fireEvent.pointerDown(text, touch());
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 50));
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(60));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(text, touch());
    fireEvent.click(text);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a short tap, scrolling, a mouse or a press on a link do nothing', () => {
    vi.useFakeTimers();
    const onLongPress = vi.fn();
    render(<Row onLongPress={onLongPress} />);
    const text = screen.getByText('text');
    fireEvent.pointerDown(text, touch());
    fireEvent.pointerUp(text, touch());
    fireEvent.pointerDown(text, touch(0, 0));
    fireEvent.pointerMove(text, touch(0, 30));
    fireEvent.pointerDown(text, { ...touch(), pointerType: 'mouse' });
    fireEvent.pointerDown(screen.getByText('link'), touch());
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS * 2));
    expect(onLongPress).not.toHaveBeenCalled();
  });
});

describe('message actions sheet', () => {
  const base = {
    open: true,
    onClose: vi.fn(),
    summary: 'Ala: hello',
    quickReactions: ['👍', '❤️'],
    allReactions: ['👍', '❤️', '🔥'],
    mine: ['❤️'],
  };

  it('reacts with a quick or a picked emoji and closes', () => {
    const onReact = vi.fn();
    const onClose = vi.fn();
    render(<MessageActionsSheet {...base} onClose={onClose} onReact={onReact} items={[]} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Ala: hello')).toBeTruthy();
    const heart = screen.getByRole('button', { name: 'Reakcja ❤️' });
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(heart);
    expect(onReact).toHaveBeenCalledWith('❤️');
    expect(onClose).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj reakcję' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reakcja 🔥' }));
    expect(onReact).toHaveBeenCalledWith('🔥');
  });

  it('runs an action after the sheet closed; no reaction row without write access', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <MessageActionsSheet
        {...base}
        quickReactions={[]}
        onClose={onClose}
        onReact={vi.fn()}
        items={[{ label: 'Kopiuj link', onSelect }, { type: 'separator' }, { label: 'Usuń', danger: true, onSelect: vi.fn() }]}
      />,
    );
    expect(screen.queryByRole('group')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Kopiuj link' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    act(() => vi.runAllTimers());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
