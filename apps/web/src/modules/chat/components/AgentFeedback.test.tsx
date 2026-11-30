import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const put = vi.fn(async (_path: string, _body: unknown) => ({ feedback: { rating: 'down', lesson: 'suggested', memoryId: 'm1' } }));
const del = vi.fn(async () => ({ ok: true }));
const get = vi.fn(async () => ({ ratings: {} as Record<string, string> }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: { put: (p: string, b: unknown) => put(p, b), delete: () => del(), get: () => get() } }));
const toastSuccess = vi.fn();
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: (...a: unknown[]) => toastSuccess(...a), info: vi.fn() } }));

import { FeedbackButtons, FeedbackPanel, isRateableAgentReply } from './AgentFeedback';

const msg = { id: 'msg-1', channelId: 'ch-1' };
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('private feedback on agent replies', () => {
  it('only finished agent replies can be rated', () => {
    const base = { author: { kind: 'agent' as const, id: 'a' }, metadata: {}, deletedAt: null };
    expect(isRateableAgentReply(base)).toBe(true);
    expect(isRateableAgentReply({ ...base, metadata: { streaming: true } })).toBe(false);
    expect(isRateableAgentReply({ ...base, metadata: { kind: 'agent_unavailable' } })).toBe(false);
    expect(isRateableAgentReply({ ...base, author: { kind: 'user', id: 'u' } })).toBe(false);
    expect(isRateableAgentReply({ ...base, deletedAt: '2026-01-01' })).toBe(false);
  });

  it('thumbs show the pressed state', () => {
    const onDown = vi.fn();
    render(<FeedbackButtons rating="up" onUp={vi.fn()} onDown={onDown} />);
    expect(screen.getByRole('button', { name: 'Dobra odpowiedź' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Słaba odpowiedź/ }));
    expect(onDown).toHaveBeenCalled();
  });

  it('„Co poprawić?” sends reasons and a comment; empty cannot be sent', async () => {
    const onClose = vi.fn();
    wrap(<FeedbackPanel m={msg} agentName="Pszczoła" onClose={onClose} />);
    expect(screen.getByText('Widzisz to tylko Ty')).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Wyślij' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Za długo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zły ton' }));
    fireEvent.change(screen.getByLabelText('Twoja uwaga dla agenta'), { target: { value: '  Skracaj  ' } });
    fireEvent.click(send);
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/feedback', { messageId: 'msg-1', rating: 'down', reasons: ['too_long', 'tone'], comment: 'Skracaj' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toastSuccess.mock.calls[0]![0]).toContain('właściciela agenta');
  });
});
