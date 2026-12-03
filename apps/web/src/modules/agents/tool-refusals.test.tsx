import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ToolRefusal } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
let session = { user: { id: 'u1', name: 'Ala' }, admin: false };
let capability: boolean | null = true;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ user: session.user, hasRole: (r: string) => r === 'admin' && session.admin }),
  useServerCapability: () => capability,
  useWsEvent: () => {},
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params }: { children: React.ReactNode; params: { runId: string } }) => <a href={`/agents/runs/${params.runId}`}>{children}</a>,
}));

import { RunToolRefusals } from './tool-refusals';

const refusal = (over: Partial<ToolRefusal> = {}): ToolRefusal => ({
  id: 'f1',
  runId: 'r1',
  agentId: 'a1',
  approvalId: 'ap1',
  principalId: 'u1',
  title: 'Run command: npm run seed',
  tool: 'Bash',
  waitedMs: 15 * 60_000,
  refusedAt: new Date().toISOString(),
  finish: null,
  ...over,
});

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  session = { user: { id: 'u1', name: 'Ala' }, admin: false };
  capability = true;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RunToolRefusals (PLQ-561 part 8)', () => {
  it('lists a refused call with a neutral "Refused" chip and "Approve and finish" for the person asked; a retry sends the same click key', async () => {
    get.mockResolvedValue({ refusals: [refusal()] });
    post.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ refusal: refusal(), runId: 'r2' });
    wrap(<RunToolRefusals runId="r1" runActive={false} />);
    expect(await screen.findByText('Run command: npm run seed')).toBeTruthy();
    expect(screen.getByText('Odmówione').closest('[data-tone]')?.getAttribute('data-tone')).toBe('warning');
    const button = screen.getByRole('button', { name: 'Zatwierdź i dokończ' });
    fireEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[0]![0]).toBe('/api/agents/tool-refusals/f1/finish');
    expect((post.mock.calls[0]![1] as { requestId: string }).requestId).toBe((post.mock.calls[1]![1] as { requestId: string }).requestId);
  });

  it('offers nothing to a member who was not asked, and waits while the run works', async () => {
    get.mockResolvedValue({ refusals: [refusal({ principalId: 'u2' })] });
    wrap(<RunToolRefusals runId="r1" runActive={false} />);
    await screen.findByText('Run command: npm run seed');
    expect(screen.queryByRole('button', { name: 'Zatwierdź i dokończ' })).toBeNull();
    cleanup();
    get.mockResolvedValue({ refusals: [refusal()] });
    wrap(<RunToolRefusals runId="r1" runActive />);
    const button = await screen.findByRole('button', { name: 'Zatwierdź i dokończ' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Dostępne, gdy przebieg się zakończy.')).toBeTruthy();
  });

  it('shows who finished it and links the turn', async () => {
    get.mockResolvedValue({ refusals: [refusal({ finish: { by: { id: 'u1', name: 'Ala' }, at: new Date().toISOString(), runId: 'r2', usedAt: new Date().toISOString() } })] });
    wrap(<RunToolRefusals runId="r1" runActive={false} />);
    expect(await screen.findByText(/Zatwierdzono i dokończono \(Ty\)/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Otwórz turę/ }).getAttribute('href')).toBe('/agents/runs/r2');
    expect(screen.queryByRole('button', { name: 'Zatwierdź i dokończ' })).toBeNull();
  });

  it('renders nothing without refusals or on a server without the capability', async () => {
    get.mockResolvedValue({ refusals: [] });
    const { container } = wrap(<RunToolRefusals runId="r1" runActive={false} />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    cleanup();
    capability = false;
    get.mockClear();
    wrap(<RunToolRefusals runId="r1" runActive={false} />);
    expect(get).not.toHaveBeenCalled();
  });
});
