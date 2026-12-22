import type { AgentRunEvent } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTranscript, mergeEvents } from '../transcript';
import { createLiveEvents, LIVE_EVENTS_FLUSH_MS } from './live-events';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const tokens = (text: string): AgentRunEvent[] => (text.match(/.{1,3}/gs) ?? []).map((part) => ({ type: 'text_delta', text: part }));

const RUN: AgentRunEvent[] = [
  { type: 'status', status: 'running' },
  { type: 'thinking', text: 'Planning' },
  ...tokens('I will read the code first.'),
  { type: 'message', text: 'I will read the code first.' },
  { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a.ts' } },
  { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'ls' } },
  ...tokens('While that runs'),
  { type: 'tool_result', id: 't2', output: 'a.ts', isError: false },
  ...tokens(', a note.'),
  { type: 'tool_result', id: 't1', output: 'boom', isError: true },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
  { type: 'user_message', text: 'Be brief', mode: 'steer', authorName: 'Ann' },
  ...tokens('Ok.'),
  { type: 'approval_request', requestId: 'q1', title: 'Run tests' },
  { type: 'error', message: 'Careful' },
  { type: 'error', message: 'Careful' },
  { type: 'guard', guard: 'reply_guard', message: 'nudged' },
  ...tokens('All done, tests pass.'),
  { type: 'message', text: 'All done, tests pass.' },
  { type: 'usage', usage: { inputTokens: 20, outputTokens: 9 } },
  { type: 'done', result: 'ok', status: 'succeeded' },
];
const persistable = (events: readonly AgentRunEvent[]) => events.filter((e) => e.type !== 'text_delta');

describe('createLiveEvents', () => {
  it.each([1, 7, 30, 200])('publishes the transcript of every event received so far, with an event every %i ms', (gapMs) => {
    const live = createLiveEvents();
    let received = 0;
    let publishes = 0;
    live.subscribe(() => {
      publishes++;
      expect(buildTranscript(live.snapshot())).toEqual(buildTranscript(RUN.slice(0, received)));
    });
    for (const event of RUN) {
      live.push(event);
      received++;
      vi.advanceTimersByTime(gapMs);
    }
    vi.advanceTimersByTime(LIVE_EVENTS_FLUSH_MS);
    expect(publishes).toBeLessThanOrEqual(Math.ceil((RUN.length * gapMs) / LIVE_EVENTS_FLUSH_MS) + 1);
    expect(buildTranscript(live.snapshot())).toEqual(buildTranscript(RUN));
  });

  it('gives the same transcript as unbatched events for every refetch window', () => {
    for (let start = 1; start < RUN.length; start++) {
      for (const end of [start, start + 3, start + 12]) {
        const live = createLiveEvents();
        for (const [i, event] of RUN.entries()) {
          if (i === start) live.markRefetchStart();
          if (i === end) live.dropRefetched();
          live.push(event);
          vi.advanceTimersByTime(17);
        }
        if (end >= RUN.length) live.dropRefetched();
        live.flush();
        const persisted = persistable(RUN.slice(0, start));
        expect(buildTranscript(mergeEvents(persisted, live.snapshot()))).toEqual(buildTranscript(mergeEvents(persisted, RUN.slice(start))));
      }
    }
  });

  it('keeps one entry for a stream of tokens and leaves published snapshots untouched', () => {
    const live = createLiveEvents();
    live.push({ type: 'text_delta', text: 'a' });
    vi.advanceTimersByTime(LIVE_EVENTS_FLUSH_MS);
    const first = live.snapshot();
    live.push({ type: 'text_delta', text: 'b' });
    vi.advanceTimersByTime(LIVE_EVENTS_FLUSH_MS);
    expect(live.snapshot()).toEqual([{ type: 'text_delta', text: 'ab' }]);
    expect(first).toEqual([{ type: 'text_delta', text: 'a' }]);
  });

  it('publishes nothing after dispose', () => {
    const live = createLiveEvents();
    const listener = vi.fn();
    live.subscribe(listener);
    live.push({ type: 'text_delta', text: 'a' });
    live.dispose();
    expect(vi.getTimerCount()).toBe(0);
    live.flush();
    expect(listener).not.toHaveBeenCalled();
  });
});
