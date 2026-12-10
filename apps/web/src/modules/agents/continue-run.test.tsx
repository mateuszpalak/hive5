import { continueRunPreviewSchema, continueRunResponseSchema, releaseRunResponseSchema } from '@hive/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { NO_RUNNER_MARK, type ContinueRunPreview } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { AgentRunDetails } from './types';

const post = vi.fn();
const get = vi.fn();
const navigate = vi.fn();
let capability: boolean | null = true;
let hash = '';
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1' } }),
  useServerCapability: () => capability,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, params, className }: { children: ReactNode; params?: { runId?: string }; className?: string }) => (
    <a href={`/agents/runs/${params?.runId ?? ''}`} className={className}>
      {children}
    </a>
  ),
  useNavigate: () => navigate,
  useLocation: ({ select }: { select: (l: { hash: string }) => string }) => select({ hash }),
}));

const { ContinuationNote, RunContinueBox, WorkBlockContinueButton, WorkBlockContinueForm, runContinuation, windowEndLabel } = await import('./continue-run');

afterEach(() => {
  cleanup();
  post.mockReset();
  get.mockReset();
  navigate.mockReset();
  capability = true;
  hash = '';
  setLocalePreference('pl');
});

const preview = (over: Partial<ContinueRunPreview> = {}): ContinueRunPreview => ({
  runId: 'r1',
  mode: 'same_session',
  payer: true,
  outsideWorkflow: false,
  direct: false,
  windowEndsAt: null,
  waiting: false,
  canEnd: false,
  ...over,
});
const run = (over: Partial<AgentRunDetails> = {}) => ({ id: 'r1', actingUserId: 'u1', prompt: 'Write the docs', error: null, context: {}, ...over }) as AgentRunDetails;

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('run page: Add an instruction', () => {
  it('the payer: a neutral "Done, can continue" chip, "same session", Start fresh; sending opens the new run', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview());
    post.mockResolvedValue({ run: { id: 'r2' }, mode: 'new_session', continuesRunId: 'r1' });
    wrap(<RunContinueBox run={run()} status="succeeded" />);
    const chip = await screen.findByText('Done, can continue');
    expect(chip.closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral');
    expect(get).toHaveBeenCalledWith('/api/agents/runs/r1/continue', continueRunPreviewSchema);
    expect(screen.getByText(/^Same session/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Start fresh' }));
    fireEvent.change(screen.getByLabelText('Instruction for the agent'), { target: { value: '  now the tests ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/runs/$runId', params: { runId: 'r2' } }));
    expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/continue', expect.objectContaining({ text: 'now the tests', fresh: true, requestId: expect.any(String) }), continueRunResponseSchema);
  });

  it('D70: the field works like the chat composer: a muted round Send while empty, Shift+Enter adds a line, Enter sends', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview({ payer: false, mode: 'new_session' }));
    post.mockResolvedValue({ run: { id: 'r2' }, mode: 'new_session', continuesRunId: 'r1' });
    wrap(<RunContinueBox run={run()} status="succeeded" />);
    const field = (await screen.findByLabelText('Instruction for the agent')) as HTMLTextAreaElement;
    expect(field.tagName).toBe('TEXTAREA');
    const sendButton = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'now add the tests' } });
    expect(sendButton.disabled).toBe(false);
    expect(fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(post).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/continue', expect.objectContaining({ text: 'now add the tests' }), continueRunResponseSchema));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('PLQ-617 "Wait for me": a neutral "Waiting for you" chip, the window end, and "End" for the payer', async () => {
    setLocalePreference('en');
    const end = new Date(Date.now() + 30 * 60_000);
    end.setSeconds(0, 0);
    get.mockResolvedValue(preview({ windowEndsAt: end.toISOString(), waiting: true, canEnd: true }));
    post.mockResolvedValue({ runId: 'r1', deviceNotified: true });
    wrap(<RunContinueBox run={run()} status="succeeded" />);
    const chip = await screen.findByText('Waiting for you');
    expect(chip.closest('[data-tone]')?.getAttribute('data-tone')).toBe('neutral');
    expect(screen.getByText(`Same session (until ${windowEndLabel(end.toISOString())}): the agent picks up where it stopped, in the same folder.`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/release', {}, releaseRunResponseSchema));
    expect(screen.getByLabelText('Instruction for the agent')).toBeTruthy();
  });

  it('PLQ-617 "End by itself": the window end is shown, nothing waits, no "End"', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview({ windowEndsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), waiting: false, canEnd: true }));
    wrap(<RunContinueBox run={run()} status="succeeded" />);
    expect(await screen.findByText('Done, can continue')).toBeTruthy();
    expect(screen.getByText(/^Same session \(until /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End' })).toBeNull();
  });

  it('windowEndLabel: the time today, the day and time later', () => {
    setLocalePreference('en');
    const now = new Date('2026-12-04T10:00:00');
    expect(windowEndLabel(new Date('2026-12-04T18:40:00').toISOString(), now)).toMatch(/18:40|6:40/);
    expect(windowEndLabel(new Date('2026-12-07T09:05:00').toISOString(), now)).toMatch(/Dec/);
  });

  it('another reader: "new session with context", no Start fresh; a workflow step says it runs outside the workflow', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview({ mode: 'new_session', payer: false, outsideWorkflow: true }));
    wrap(<RunContinueBox run={run({ actingUserId: 'u2' })} status="failed" />);
    expect(await screen.findByText('Ended, can continue')).toBeTruthy();
    expect(screen.getByText(/^New session with context/)).toBeTruthy();
    expect(screen.getByText(/Runs outside the workflow/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('a run with an open review says it is "Revise"; Polish wording', async () => {
    get.mockResolvedValue(preview({ mode: 'revise' }));
    wrap(<RunContinueBox run={run()} status="succeeded" />);
    expect(await screen.findByText('Gotowe, można kontynuować')).toBeTruthy();
    expect(screen.getByText(/liczy się jako „Popraw”/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wyślij' })).toBeTruthy();
  });

  it('nothing while the run works, without the capability, or when the server says it cannot continue', async () => {
    get.mockResolvedValue(preview());
    const { container, unmount } = wrap(<RunContinueBox run={run()} status="running" />);
    expect(container.innerHTML).toBe('');
    expect(get).not.toHaveBeenCalled();
    unmount();
    capability = null;
    const second = wrap(<RunContinueBox run={run()} status="succeeded" />);
    expect(second.container.innerHTML).toBe('');
    expect(get).not.toHaveBeenCalled();
    second.unmount();
    capability = true;
    get.mockResolvedValue(preview({ mode: null }));
    const third = wrap(<RunContinueBox run={run()} status="succeeded" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(third.container.querySelector('[data-testid="run-continue"]')).toBeNull();
  });

  it('a same-session continuation whose device never came online: "Start fresh on another device" continues the source fresh (g1)', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview({ runId: 'r2', mode: 'same_session' }));
    post.mockResolvedValue({ run: { id: 'r3' }, mode: 'new_session', continuesRunId: 'r1' });
    const blocked = run({
      id: 'r2',
      status: 'failed',
      prompt: 'And a changelog',
      error: `None of your devices came online within 30 min, so the run did not start. ${NO_RUNNER_MARK}.`,
      context: { continuation: { runId: 'r1', session: 'same' } },
    });
    wrap(<RunContinueBox run={blocked} status="failed" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start fresh on another device' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/continue', { text: 'And a changelog', fresh: true, requestId: 'fresh:r2' }, continueRunResponseSchema));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/runs/$runId', params: { runId: 'r3' } }));
  });

  it('a continuation links to the run it continues', () => {
    setLocalePreference('en');
    expect(runContinuation(run({ context: { continuation: { runId: 'r0', session: 'new' } } }))).toEqual({ runId: 'r0', session: 'new' });
    expect(runContinuation(run({ context: { continuation: { runId: 5 } as never } }))).toBeNull();
    render(<ContinuationNote run={run({ context: { continuation: { runId: 'r0', session: 'same' } } })} />);
    expect(screen.getByText('Continues an earlier run (same session)').closest('a')?.getAttribute('href')).toBe('/agents/runs/r0');
  });
});

describe('chat work block: Add instruction', () => {
  it('shows in a channel and opens the field; not in a DM', async () => {
    setLocalePreference('en');
    get.mockResolvedValue(preview({ mode: 'new_session', payer: false }));
    const onOpen = vi.fn();
    const first = wrap(<WorkBlockContinueButton runId="r1" status="succeeded" onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add instruction' }));
    expect(onOpen).toHaveBeenCalled();
    first.unmount();

    wrap(<WorkBlockContinueForm runId="r1" status="succeeded" onClose={() => {}} />);
    expect(await screen.findByLabelText('Instruction for the agent')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    cleanup();

    get.mockResolvedValue(preview({ direct: true }));
    const dm = wrap(<WorkBlockContinueButton runId="r9" status="succeeded" onOpen={onOpen} />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/agents/runs/r9/continue', continueRunPreviewSchema));
    expect(dm.container.innerHTML).toBe('');
  });
});
