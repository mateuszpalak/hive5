import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import type { AgentActivityRow, RunStatus } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { RunStatusLine } from './RunStatusLine';

const START = '2026-12-31T10:00:00Z';
const END = '2026-12-31T10:00:42Z';
const row = (over: Partial<AgentActivityRow>): AgentActivityRow => ({
  id: 'a',
  runId: 'r1',
  verb: 'read',
  object: 'src/a.ts',
  outcome: null,
  status: 'ok',
  collapsedKind: null,
  rawRef: { fromSeq: 0, toSeq: 1 },
  startedAt: START,
  finishedAt: START,
  ...over,
});
const line = (status: RunStatus, rows: AgentActivityRow[] = [], { id = 'r1', streaming = false } = {}) => (
  <RunStatusLine run={{ id, startedAt: START, finishedAt: status === 'succeeded' ? END : null }} status={status} rows={rows} streaming={streaming} />
);
const text = () => screen.getByTestId('run-status-line').textContent;

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  setLocalePreference('en');
});
afterEach(() => {
  MotionGlobalConfig.skipAnimations = false;
  cleanup();
  setLocalePreference('pl');
});

describe('the status line of a run (PLQ-998, D238)', () => {
  it('names the step that works now, then the result, the time and the steps', async () => {
    const { rerender } = render(line('running'));
    expect(text()).toBe('Working…');
    rerender(line('running', [row({ status: 'running', verb: 'tested', object: 'npm test' })]));
    await waitFor(() => expect(text()).toContain('Running tests npm test'));
    rerender(line('succeeded', [row({}), row({ id: 'b', status: 'error' })]));
    await waitFor(() => expect(text()).toContain('Done in 42 s · 2 steps · 1 error'), { timeout: 2000 });
  });

  it('says nothing while the answer is written, while a person is awaited, or after a failure', () => {
    for (const ui of [line('running', [], { streaming: true }), line('blocked'), line('failed')]) {
      const { container } = render(ui);
      expect(container.textContent).toBe('');
      cleanup();
    }
  });

  it('stays silent for a run that had ended before the page opened, also after a switch from a working one', () => {
    const { rerender, container } = render(line('running'));
    rerender(line('succeeded', [], { id: 'r2' }));
    expect(container.textContent).toBe('');
  });
});
