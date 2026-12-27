import type { AgentRunEvent, HiveEventMap, HiveEventType } from '@hive/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Transcript from '../transcript';

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();
const pendingRunFetches: { runId: string; resolve: (events: AgentRunEvent[]) => void }[] = [];

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1' } }),
  useWsTopic: () => undefined,
  useWsEvent: (type: string, handler: Handler) => handlers.set(type, handler),
  api: {
    get: (path: string) => {
      const runId = /^\/api\/agents\/runs\/([^/]+)$/.exec(path)?.[1];
      if (!runId) return Promise.resolve([]);
      return new Promise((resolve) => {
        pendingRunFetches.push({
          runId,
          resolve: (events) =>
            resolve({ run: { id: runId, privateView: true }, approvals: [], events: events.map((data, seq) => ({ seq, type: data.type, data, createdAt: '2026-12-01T10:00:00.000Z' })) }),
        });
      });
    },
  },
}));

const buildCalls = vi.fn();
vi.mock('../transcript', async () => {
  const actual = await vi.importActual<typeof Transcript>('../transcript');
  return {
    ...actual,
    buildTranscript: (events: readonly AgentRunEvent[]) => {
      buildCalls(events);
      return actual.buildTranscript(events);
    },
  };
});

const { useRun } = await import('../api');
const { useLiveRun, useStickToBottom } = await import('./use-live-run');
const { LIVE_EVENTS_FLUSH_MS } = await import('./live-events');

const delta = (text: string): AgentRunEvent => ({ type: 'text_delta', text });
const message = (text: string): AgentRunEvent => ({ type: 'message', text });
const running: AgentRunEvent = { type: 'status', status: 'running' };

const emit = <K extends HiveEventType>(type: K, payload: HiveEventMap[K]) => act(() => handlers.get(type)?.(payload));
const receive = (event: AgentRunEvent, runId = 'r1') => emit('agent.run.event', { runId, agentId: 'a1', event });
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const land = async (events: AgentRunEvent[]) => {
  act(() => pendingRunFetches.shift()!.resolve(events));
  await advance(1);
};

function mountRun() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(
    ({ runId }) => {
      const query = useRun(runId);
      return { query, ...useLiveRun(runId, query) };
    },
    { wrapper, initialProps: { runId: 'r1' } },
  );
  const texts = () => hook.result.current.transcript.items.map((i) => ('text' in i ? i.text : i.kind));
  return { ...hook, client, texts };
}

async function mountLoadedRun() {
  const mounted = mountRun();
  await land([running]);
  buildCalls.mockClear();
  return mounted;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  handlers.clear();
  pendingRunFetches.length = 0;
  buildCalls.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useLiveRun', () => {
  it('applies a burst of tokens once per flush interval, in order', async () => {
    const { texts } = await mountLoadedRun();
    for (const text of ['a', 'b', 'c']) receive(delta(text));
    expect(texts()).toEqual([]);
    expect(buildCalls).not.toHaveBeenCalled();
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['abc']);
    expect(buildCalls).toHaveBeenCalledTimes(1);
    receive(delta('d'));
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['abcd']);
    expect(buildCalls).toHaveBeenCalledTimes(2);
  });

  it.each<AgentRunEvent>([running, { type: 'approval_request', requestId: 'q1', title: 'Run Bash' }, { type: 'done', result: null, status: 'succeeded' }])(
    'applies and refetches immediately on $type',
    async (event) => {
      const { texts } = await mountLoadedRun();
      receive(delta('a'));
      receive(event);
      expect(texts()[0]).toBe('a');
      expect(pendingRunFetches).toHaveLength(1);
    },
  );

  it('drops events buffered before a refetch starts and keeps the ones buffered during it', async () => {
    const { result, texts } = await mountLoadedRun();
    receive(message('before'));
    await act(async () => {
      void result.current.query.refetch();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.query.isFetching).toBe(true);
    expect(texts()).toEqual(['before']);
    receive(message('during'));
    await land([running, message('persisted')]);
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['persisted', 'during']);
  });

  it('does not merge a token that arrives during a refetch into one that arrived before it', async () => {
    const { result, texts } = await mountLoadedRun();
    receive(delta('before'));
    await act(async () => {
      void result.current.query.refetch();
      await vi.advanceTimersByTimeAsync(1);
    });
    receive(delta(' dur'));
    await advance(LIVE_EVENTS_FLUSH_MS);
    receive(delta('ing'));
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['before during']);
    await land([running, message('persisted')]);
    expect(texts()).toEqual(['persisted', ' during']);
  });

  it('shows no event of the previous run after switching runs', async () => {
    const { rerender, texts } = await mountLoadedRun();
    receive(delta('applied'));
    await advance(LIVE_EVENTS_FLUSH_MS);
    receive(delta(' buffered'));
    rerender({ runId: 'r2' });
    expect(texts()).toEqual([]);
    receive(delta('late'), 'r1');
    receive(delta('second run'), 'r2');
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['second run']);
  });

  it('clears the flush timer on unmount', async () => {
    const { unmount, client } = await mountLoadedRun();
    const idleTimers = vi.getTimerCount();
    receive(delta('a'));
    expect(vi.getTimerCount()).toBe(idleTimers + 1);
    unmount();
    client.clear();
    expect(vi.getTimerCount()).toBe(0);
    await advance(LIVE_EVENTS_FLUSH_MS * 2);
    expect(buildCalls).not.toHaveBeenCalled();
  });

  it('flushes in a hidden tab, where animation frames do not run', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { texts } = await mountLoadedRun();
    receive(delta('a'));
    await advance(LIVE_EVENTS_FLUSH_MS);
    expect(texts()).toEqual(['a']);
  });
});

describe('useStickToBottom', () => {
  it('follows streamed text that grows without adding an item', () => {
    let scroller: HTMLDivElement | null = null;
    function Page({ content }: { content: object }) {
      const stick = useStickToBottom(content);
      return (
        <div
          ref={(el) => {
            stick.scroller.current = el;
            scroller = el;
          }}
          onScroll={stick.onScroll}
        />
      );
    }
    const { rerender } = render(<Page content={{}} />);
    const el = scroller as unknown as HTMLDivElement;
    Object.defineProperty(el, 'scrollHeight', { value: 500, configurable: true });
    rerender(<Page content={{}} />);
    expect(el.scrollTop).toBe(500);
  });
});
