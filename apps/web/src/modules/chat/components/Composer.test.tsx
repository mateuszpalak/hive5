import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/shell', () => ({ ws: { sendTyping: vi.fn() } }));
vi.mock('../hooks', () => ({
  useMentionCandidates: () => [
    { kind: 'agent', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Code Reviewer', hint: 'reviewer', avatar: null },
    { kind: 'user', id: '11111111-1111-4111-8111-111111111111', name: 'Ala Kowalska', hint: 'ala@example.com', avatar: null },
  ],
}));

import { Composer } from './Composer';

afterEach(cleanup);

describe('Composer', () => {
  it('autocompletes a mention and sends markup on Enter', async () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="c1" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'hej @rev', selectionStart: 8 } });
    expect(screen.getByRole('listbox', { name: 'Wzmianki' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(box.value).toBe('hej @Code Reviewer ');
    fireEvent.change(box, { target: { value: 'hej @Code Reviewer zobacz', selectionStart: 25 } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('hej @[Code Reviewer](agent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa) zobacz'));
    await vi.waitFor(() => expect(box.value).toBe(''));
  });

  it('keeps newlines with Shift+Enter and ignores empty messages', () => {
    const onSubmit = vi.fn();
    render(<Composer channelId="c2" onSubmit={onSubmit} />);
    const box = screen.getByRole('textbox');
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'a', selectionStart: 1 } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
