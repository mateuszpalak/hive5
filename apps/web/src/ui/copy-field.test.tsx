import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { copyWithToast } from './copy';
import { CopyField } from './CopyField';
import { Toaster } from './Toast';

const h = vi.hoisted(() => ({ copyText: vi.fn<(text: string) => Promise<boolean>>() }));
vi.mock('@/lib/clipboard', () => ({ copyText: h.copyText }));

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

describe('CopyField', () => {
  it('copies the text, says so on the button and goes back to Copy', async () => {
    vi.useFakeTimers();
    h.copyText.mockResolvedValue(true);
    render(<CopyField text={'claude mcp add \\\n  hive'} testId="command" />);
    expect(screen.getByTestId('command').textContent).toBe('claude mcp add \\\n  hive');
    await press('Copy');
    expect(h.copyText).toHaveBeenCalledWith('claude mcp add \\\n  hive');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1500));
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('names what it copies when it has a label', async () => {
    h.copyText.mockResolvedValue(true);
    render(<CopyField text="hive_rpt_x" label="Token" />);
    expect(screen.getByLabelText('Token').textContent).toBe('hive_rpt_x');
    await press('Copy: Token');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('shows a failure and never repeats the text in it', async () => {
    h.copyText.mockResolvedValue(false);
    setLocalePreference('pl');
    render(
      <>
        <CopyField text="hive_rpt_x" />
        <Toaster />
      </>,
    );
    await press('Kopiuj');
    expect(screen.getByRole('alert').textContent).toBe('Nie udało się skopiować');
    expect(screen.getByRole('button', { name: 'Kopiuj' })).toBeTruthy();
  });
});

describe('copyWithToast', () => {
  it('reports success and failure with their descriptions', async () => {
    render(<Toaster />);
    h.copyText.mockResolvedValue(true);
    await act(async () => expect(await copyWithToast('x', { copied: 'Link copied', copiedDescription: 'Paste it' })).toBe(true));
    expect(screen.getByRole('status').textContent).toBe('Link copied. Paste it');
    h.copyText.mockResolvedValue(false);
    await act(async () => expect(await copyWithToast('x', { copied: 'Link copied', failedDescription: 'Copy it by hand' })).toBe(false));
    expect(screen.getByRole('alert').textContent).toBe('Could not copy. Copy it by hand');
  });
});
