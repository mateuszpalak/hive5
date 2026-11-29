import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AgentRunEvent } from '@hive/contracts';
import { ChipsInput, LimitBar } from './components';
import { formatResetAt, formatResetIn, formatUsage, limitTone, preview, relativeTime } from './format';
import { Picker, defaultValues } from './AgentForm';
import { toAgentBody } from './api';
import { buildTranscript, mergeEvents, splitToolName } from './transcript';

const NOW = Date.parse('2026-11-26T10:00:00Z');

describe('transcript', () => {
  const events: AgentRunEvent[] = [
    { type: 'status', status: 'running' },
    { type: 'text_delta', text: 'Sprawdzam' },
    { type: 'text_delta', text: ' kod' },
    { type: 'message', text: 'Sprawdzam kod.' },
    { type: 'tool_use', id: 't1', name: 'mcp__hive__search_knowledge', input: { query: 'auth' } },
    { type: 'text_delta', text: 'Wynik' },
    { type: 'tool_result', id: 't1', output: 'brak', isError: false },
    { type: 'approval_request', requestId: 'a1', title: 'Uruchomić testy?' },
    { type: 'error', message: 'Uwaga' },
    { type: 'error', message: 'Uwaga' },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
    { type: 'done', result: 'ok', status: 'succeeded' },
  ];

  it('builds items: streamed text replaced by the final message, tools paired with results', () => {
    const t = buildTranscript(events);
    expect(t.items.map((i) => i.kind)).toEqual(['text', 'tool', 'text', 'approval', 'error', 'done']);
    expect(t.items[0]).toMatchObject({ text: 'Sprawdzam kod.', streaming: false });
    expect(t.items[1]).toMatchObject({ output: 'brak', done: true });
    expect(t.items[2]).toMatchObject({ text: 'Wynik', streaming: false });
    expect(t.status).toBe('succeeded');
    expect(t.usage).toEqual({ inputTokens: 1, outputTokens: 2 });
  });

  it('keeps streaming text open while a run is live', () => {
    const t = buildTranscript([
      { type: 'text_delta', text: 'Cz' },
      { type: 'text_delta', text: 'eść' },
    ]);
    expect(t.items).toEqual([{ kind: 'text', key: 'i0', text: 'Cześć', streaming: true }]);
  });

  it('merges persisted and live events without duplicates', () => {
    const persisted: AgentRunEvent[] = [
      { type: 'status', status: 'running' },
      { type: 'message', text: 'A' },
    ];
    const live: AgentRunEvent[] = [
      { type: 'message', text: 'A' },
      { type: 'text_delta', text: 'B' },
      { type: 'message', text: 'B' },
    ];
    expect(mergeEvents(persisted, live)).toEqual([...persisted, { type: 'text_delta', text: 'B' }, { type: 'message', text: 'B' }]);
    expect(mergeEvents([...persisted, { type: 'done', result: null, status: 'succeeded' }], live)).toHaveLength(3);
    expect(mergeEvents(persisted, [])).toEqual(persisted);
  });

  it('splits MCP tool names', () => {
    expect(splitToolName('mcp__hive__create_task')).toEqual({ name: 'create_task', server: 'hive' });
    expect(splitToolName('Bash')).toEqual({ name: 'Bash', server: null });
  });
});

describe('format', () => {
  it('formats reset times', () => {
    expect(formatResetIn(null, NOW)).toBe('');
    expect(formatResetIn('2026-11-26T09:00:00Z', NOW)).toBe('odnowiony');
    expect(formatResetIn('2026-11-26T10:20:00Z', NOW)).toBe('za 20 min');
    expect(formatResetIn('2026-11-26T12:15:00Z', NOW)).toBe('za 2 godz. 15 min');
    expect(formatResetIn('2026-11-27T13:00:00Z', NOW)).toBe('za 1 dzień 3 godz.');
    expect(formatResetIn('2026-11-29T10:00:00Z', NOW)).toBe('za 3 dni');
    expect(formatResetAt('2026-11-26T12:15:00Z', NOW)).toMatch(/^dziś \d{2}:\d{2}$/);
  });

  it('classifies usage and formats tokens', () => {
    expect([limitTone(null), limitTone(10), limitTone(75), limitTone(95)]).toEqual(['unknown', 'ok', 'warning', 'danger']);
    expect(formatUsage({ inputTokens: 1200, outputTokens: 300, costUsd: 0.0123 })).toBe('1,5 tys. tokenów · ≈ $0.012');
    expect(relativeTime('2026-11-26T09:58:00Z', NOW)).toBe('2 min temu');
    expect(preview({ a: 'x'.repeat(300) }, 20)).toHaveLength(20);
  });

  it('serialises the agent form', () => {
    const body = toAgentBody({ ...defaultValues(), name: '  Reviewer ', avatar: '  ' });
    expect(body).toMatchObject({ name: 'Reviewer', avatar: null, provider: 'claude', model: 'sonnet', permissions: 'ask_first', knowledgeScope: { kind: 'org' }, runnerTarget: 'server' });
  });
});

describe('components', () => {
  it('renders a limit bar with percentage and reset', () => {
    render(<LimitBar window={{ id: 'five_hour', label: 'Sesja (5 godzin)', usedPercent: 92.4, resetsAt: '2026-11-26T12:00:00Z' }} now={NOW} />);
    expect(screen.getByText('92%')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Sesja (5 godzin)' }).getAttribute('aria-valuenow')).toBe('92');
    expect(screen.getByText(/Reset za 2 godz\./)).toBeTruthy();
  });

  it('edits chips with Enter and Backspace', () => {
    function Harness() {
      const [v, setV] = useState<string[]>(['zwięzły']);
      return <ChipsInput value={v} onChange={setV} placeholder="cecha" id="chips" />;
    }
    const { container } = render(<Harness />);
    const input = container.querySelector('#chips') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'dokładny, zwięzły' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText('dokładny')).toBeTruthy();
    expect(screen.getAllByText('zwięzły')).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByText('dokładny')).toBeNull();
  });

  it('picks installed items only', () => {
    const onChange = vi.fn();
    render(
      <Picker
        options={[
          { slug: 'review', name: 'Review', description: 'Lista', icon: null, installed: true, version: '1.0.0' },
          { slug: 'deploy', name: 'Deploy', description: '', icon: null, installed: false, version: '1.0.0' },
        ]}
        value={['gone']}
        onChange={onChange}
        icon={null}
        emptyText="brak"
        kindLabel="skill"
      />,
    );
    fireEvent.click(screen.getByText('Review'));
    expect(onChange).toHaveBeenLastCalledWith(['gone', 'review']);
    expect((screen.getByText('Deploy').closest('button') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/niedostępny/)).toBeTruthy();
  });
});
