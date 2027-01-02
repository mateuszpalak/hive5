import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentActivityRow } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import { ActivityView } from './ActivityView';
import { readableInput, readableOutput, toolsByRow, type ToolItem } from './tool-data';

const tool = (over: Partial<ToolItem> = {}): ToolItem => ({ kind: 'tool', key: 'i0', id: 't1', name: 'Bash', input: { command: 'npm test' }, output: 'PASS', isError: false, done: true, ...over });
const row = (over: Partial<AgentActivityRow> = {}): AgentActivityRow => ({
  id: 't1',
  runId: 'run',
  verb: 'ran',
  object: 'npm test',
  outcome: null,
  status: 'ok',
  collapsedKind: null,
  rawRef: { fromSeq: 0, toSeq: 1, toolUseId: 't1' },
  startedAt: '2026-12-31T10:00:00Z',
  finishedAt: '2026-12-31T10:00:01Z',
  ...over,
});
const view = (rows: AgentActivityRow[], tools: ToolItem[]) => <ActivityView rows={rows} tools={toolsByRow(rows, tools)} />;
const step = () => screen.getByRole('button', { name: /npm test/ });

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('readable tool data', () => {
  it('shows a command, a file, a change and a written file, and keeps every other input whole', () => {
    expect(readableInput({ command: 'ls', description: 'List files' })).toEqual({ kind: 'command', text: 'ls' });
    expect(readableInput({ file_path: '/w/a.ts' })).toEqual({ kind: 'file', text: '/w/a.ts' });
    expect(readableInput({ file_path: '/w/a.ts', old_string: 'a\nb', new_string: 'a\nc' })).toEqual({ kind: 'change', text: '  a\n- b\n+ c' });
    expect(readableInput({ file_path: '/w/a.ts', content: 'hello' })).toEqual({ kind: 'content', text: 'hello' });
    for (const input of [
      { command: 'ls', run_in_background: true },
      { file_path: '/w/a.ts', offset: 10 },
      { file_path: '/w/a.ts', old_string: 'a', new_string: 'b', replace_all: true },
    ])
      expect(readableInput(input)).toEqual({ kind: 'input', text: JSON.stringify(input, null, 2) });
  });

  it('joins text blocks of a result and leaves other results as they are', () => {
    expect(
      readableOutput([
        { type: 'text', text: 'one' },
        { type: 'text', text: 'two' },
      ]),
    ).toBe('one\ntwo');
    expect(readableOutput([{ type: 'image' }])).toContain('"image"');
    expect(readableOutput(null)).toBe('');
  });

  it('gives each row its own call when a tool id comes back in a later turn', () => {
    const first = tool({ output: 'first' });
    const second = tool({ output: 'second' });
    const map = toolsByRow([row(), row({ id: 't1~9' }), row({ id: 'thought', rawRef: { fromSeq: 3, toSeq: 3 } })], [first, second]);
    expect([map.get('t1'), map.get('t1~9'), map.get('thought')]).toEqual([first, second, undefined]);
  });
});

describe('a step that opens (PLQ-997, D238)', () => {
  it('opens to the command and its result, and closes again', () => {
    render(view([row()], [tool()]));
    expect(step().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('PASS')).toBeNull();
    fireEvent.click(step());
    expect(screen.getByText('Command')).toBeTruthy();
    expect(screen.getByText('PASS')).toBeTruthy();
    fireEvent.click(step());
    expect(step().getAttribute('aria-expanded')).toBe('false');
  });

  it('is open when it failed, also when it fails while the page is open, until the person closes it', () => {
    const { rerender } = render(view([row({ status: 'running' })], [tool({ done: false, output: null })]));
    expect(step().getAttribute('aria-expanded')).toBe('false');
    rerender(view([row({ status: 'error' })], [tool({ isError: true, output: 'boom' })]));
    expect(step().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('boom')).toBeTruthy();
    fireEvent.click(step());
    rerender(view([row({ status: 'error', outcome: 'Error' })], [tool({ isError: true, output: 'boom' })]));
    expect(step().getAttribute('aria-expanded')).toBe('false');
  });

  it('a step without a saved call stays a plain line', () => {
    render(view([row()], []));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('cuts a long result until "Show all"', () => {
    const long = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    render(view([row({ status: 'error' })], [tool({ isError: true, output: long })]));
    const all = screen.getByRole('button', { name: /Show all/ });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(all);
    expect(screen.getByRole('button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true');
  });
});
