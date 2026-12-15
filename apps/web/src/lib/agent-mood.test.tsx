import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Avatar } from '@/ui/Avatar';
import { LIVE_MOOD_TTL_MS, effectiveMood, moodFromRunEvent, moodFromStatus, noteAgentStatus, noteRunEvent, resetAgentMoods } from './agent-mood';

describe('agent mood (W2)', () => {
  afterEach(() => resetAgentMoods());

  it('maps the agent status to a resting mood', () => {
    expect(moodFromStatus('idle')).toBe('idle');
    expect(moodFromStatus('working')).toBe('thinking');
    expect(moodFromStatus('blocked')).toBe('waiting');
    expect(moodFromStatus('done')).toBe('done');
    expect(moodFromStatus(undefined)).toBe('idle');
  });

  it('reads finer moods from run events', () => {
    expect(moodFromRunEvent({ type: 'thinking', text: '…' })).toBe('thinking');
    expect(moodFromRunEvent({ type: 'text_delta', text: 'a' })).toBe('typing');
    expect(moodFromRunEvent({ type: 'tool_use', id: '1', name: 'Bash', input: {} })).toBe('working');
    expect(moodFromRunEvent({ type: 'approval_request', requestId: 'r', title: 'x' })).toBe('waiting');
    expect(moodFromRunEvent({ type: 'done', result: null, status: 'succeeded' })).toBe('done');
    expect(moodFromRunEvent({ type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } } as never)).toBeNull();
  });

  it('a run-event mood holds for a few seconds, then the status shows again', () => {
    const entry = { runId: 'r1', live: { mood: 'typing' as const, at: 1_000 } };
    expect(effectiveMood('working', entry, 1_000 + LIVE_MOOD_TTL_MS - 1)).toBe('typing');
    expect(effectiveMood('working', entry, 1_000 + LIVE_MOOD_TTL_MS)).toBe('thinking');
  });

  it('a status change clears the finer mood', async () => {
    const { useAgentMood } = await import('./agent-mood');
    let seen = '';
    function Probe({ status }: { status: 'working' | 'done' }) {
      seen = useAgentMood('a1', status);
      return null;
    }
    const view = render(<Probe status="working" />);
    noteRunEvent('a1', 'r1', { type: 'tool_use', id: 't', name: 'Read', input: {} });
    view.rerender(<Probe status="working" />);
    expect(seen).toBe('working');
    noteAgentStatus('a1', 'r1');
    view.rerender(<Probe status="done" />);
    expect(seen).toBe('done');
  });
});

describe('Avatar mood', () => {
  it('a 28 px chat bee is the plush bee too, buzzing its felt wings while it types', () => {
    const { container, getByRole, unmount } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="md" mood="typing" />);
    expect(container.querySelector('[data-mood="typing"] .mascot-pose[data-plush-bee]')).toBeTruthy();
    expect(container.querySelectorAll('.mascot-wing')).toHaveLength(2);
    expect(getByRole('img', { name: 'Code Reviewer (pisze)' })).toBeTruthy();
    unmount();
  });

  it('a working plush bee at 40 px buzzes its felt wings and gets a mood label', () => {
    const { container, getByRole } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="lg" mood="typing" />);
    expect(container.querySelector('[data-mood="typing"] .mascot-pose[data-plush-bee]')).toBeTruthy();
    expect(container.querySelector('[data-plush-bee]')?.className).not.toContain('mascot-rest');
    expect(container.querySelectorAll('.mascot-wing')).toHaveLength(2);
    expect(getByRole('img', { name: 'Code Reviewer (pisze)' })).toBeTruthy();
  });

  it('waiting adds the honey hand cue', () => {
    const { container } = render(<Avatar kind="agent" name="Implementer" src="🛠️" size="xl" mood="waiting" />);
    expect(container.querySelector('.mascot-cue')).toBeTruthy();
  });

  it('list avatars (xs, 20 px) never animate; the 26 px chat avatar of a reply being written does', () => {
    expect(render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="sm" mood="working" />).container.querySelector('[data-mood="working"]')).toBeTruthy();
    cleanup();
    const { container } = render(<Avatar kind="agent" name="Code Reviewer" src="🔍" size="xs" mood="working" status="working" />);
    expect(container.querySelector('[data-mood]')).toBeNull();
    expect(container.querySelector('[data-plush-bee]')?.className).toContain('mascot-still');
  });

  it('an uploaded image keeps its own look: no felt wings', () => {
    const { container } = render(<Avatar kind="agent" name="Custom" src="https://x.test/a.png" size="lg" mood="idle" />);
    expect(container.querySelector('[data-mood="idle"]')).toBeTruthy();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://x.test/a.png');
    expect(container.querySelector('.mascot-wing')).toBeNull();
  });
});
