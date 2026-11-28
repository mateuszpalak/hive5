import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SteerMark, steerMark } from './components/SteerMark';
import { batchingText, TypingLine } from './components/TypingLine';
import { agentBatching, batchingKey, setAgentBatching } from './store';
import type { NameLookup } from './format';

/** Idea F4: one turn for a burst of messages, a message written mid-turn steered into it. */
const lookup = { userName: (id: string) => (id === 'u1' ? 'Ala' : 'Bob'), agentName: () => 'Pomocnik' } as unknown as NameLookup;

describe('steer marker', () => {
  it('only a person’s message with a valid server mark shows one', () => {
    const user = { kind: 'user' as const, id: 'u1' };
    expect(steerMark({ author: user, metadata: { agentSteer: { agentId: 'a', replyId: 'r', state: 'steered' } } })).toEqual({ agentId: 'a', replyId: 'r', state: 'steered' });
    expect(steerMark({ author: user, metadata: { agentSteer: null } })).toBeNull();
    expect(steerMark({ author: user, metadata: { agentSteer: { agentId: 'a', replyId: 'r', state: 'other' } } })).toBeNull();
    expect(steerMark({ author: { kind: 'agent', id: 'a' }, metadata: { agentSteer: { agentId: 'a', replyId: 'r', state: 'steered' } } })).toBeNull();
  });

  it('says whether the message joined the reply in progress or waits for the next one', () => {
    const { rerender } = render(<SteerMark mark={{ agentId: 'a', replyId: 'r', state: 'steered' }} lookup={lookup} />);
    expect(screen.getByText('dołączono do trwającej odpowiedzi')).toBeTruthy();
    rerender(<SteerMark mark={{ agentId: 'a', replyId: 'r', state: 'queued' }} lookup={lookup} />);
    expect(screen.getByText('w kolejce — odpowiedź po bieżącej')).toBeTruthy();
  });
});

describe('„… czeka na resztę…”', () => {
  afterEach(() => {
    agentBatching.set(new Map());
    vi.useRealTimers();
  });

  it('names the waiting agents next to the typing line', () => {
    expect(batchingText([])).toBe('');
    expect(batchingText(['Pomocnik', 'Pomocnik'])).toBe('Pomocnik czeka na resztę…');
    render(<TypingLine entries={[{ userId: 'u2' }]} lookup={lookup} waiting={[{ agentId: 'a' }]} />);
    expect(screen.getByText('Bob pisze…')).toBeTruthy();
    expect(screen.getByText('Pomocnik czeka na resztę…')).toBeTruthy();
  });

  it('keeps one entry per agent and person per conversation; clears on null or after `until`', () => {
    vi.useFakeTimers();
    const base = { channelId: 'c', threadId: null, conversationId: 'tab', agentId: 'a', userId: 'u1' };
    const key = batchingKey('c', null, 'tab');
    setAgentBatching({ ...base, until: new Date(Date.now() + 2000).toISOString() });
    setAgentBatching({ ...base, until: new Date(Date.now() + 2000).toISOString() });
    expect(agentBatching.get().get(key)).toHaveLength(1);
    expect(agentBatching.get().get(batchingKey('c', null, null))).toBeUndefined();
    setAgentBatching({ ...base, until: null });
    expect(agentBatching.get().get(key)).toBeUndefined();
    // a missed clear event: gone shortly after `until`
    setAgentBatching({ ...base, until: new Date(Date.now() + 2000).toISOString() });
    vi.advanceTimersByTime(6000);
    expect(agentBatching.get().get(key)).toBeUndefined();
  });
});
