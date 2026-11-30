import { describe, expect, it } from 'vitest';
import type { Task } from '@hive/contracts';
import { columnKeyFromName, normalizeColumns, positionAt, POSITION_STEP, renumbered, taskKeyPrefix } from './board.ts';
import { buildAgentPrompt } from './prompt.ts';
import { cleanLabels } from './repo.ts';

describe('board helpers', () => {
  it('derives column keys from Polish names', () => {
    expect(columnKeyFromName('W przeglądzie')).toBe('w_przegladzie');
    expect(columnKeyFromName('Łatki & poprawki!')).toBe('latki_poprawki');
    expect(columnKeyFromName('???')).toBe('col_x');
  });

  it('normalizes column lists', () => {
    expect(normalizeColumns([{ name: 'Nowe' }, { name: 'Nowe' }, { key: 'done', name: ' Gotowe ', isDone: true }])).toEqual([
      { key: 'nowe', name: 'Nowe', color: null, isDone: false },
      { key: 'nowe_2', name: 'Nowe', color: null, isDone: false },
      { key: 'done', name: 'Gotowe', color: null, isDone: true },
    ]);
    expect(() => normalizeColumns([])).toThrow(/co najmniej jedną/);
    expect(() =>
      normalizeColumns([
        { key: 'a', name: 'A' },
        { key: 'a', name: 'B' },
      ]),
    ).toThrow(/Zduplikowany/);
    expect(() => normalizeColumns([{ key: 'Zły klucz', name: 'A' }])).toThrow(/Niepoprawny klucz/);
    expect(() => normalizeColumns([{ name: '  ' }])).toThrow(/pusta/);
  });

  it('computes positions for inserts', () => {
    expect(positionAt([], 0)).toBe(POSITION_STEP);
    expect(positionAt([1024, 2048], 0)).toBe(0);
    expect(positionAt([1024, 2048], 1)).toBe(1536);
    expect(positionAt([1024, 2048], 2)).toBe(3072);
    expect(positionAt([1024, 2048], 99)).toBe(3072);
    expect(positionAt([1, 1 + 1e-7], 1)).toBeNull();
    expect(renumbered(3)).toEqual([1024, 2048, 3072]);
  });

  it('builds task key prefixes and cleans labels', () => {
    expect(taskKeyPrefix('web-app')).toBe('WEBA');
    expect(taskKeyPrefix('---')).toBe('TASK');
    expect(cleanLabels([' Bug', 'bug', '', 'UI'])).toEqual(['Bug', 'UI']);
  });
});

describe('agent prompt', () => {
  it('includes the task, its conversation context and the instruction', () => {
    const task: Task = {
      id: 't1',
      orgId: 'o',
      projectId: 'p',
      boardId: 'b',
      repoId: null,
      number: 7,
      title: 'Napraw logowanie',
      description: 'Błąd 500 po powrocie z Google',
      status: 'todo',
      priority: 'high',
      assignee: null,
      labels: ['bug'],
      source: { kind: 'linear', externalId: 'x', url: 'https://linear.app/x' },
      context: { conversation: { channelId: 'c', messageId: 'm', threadId: null, transcript: '**Ala**: nie działa' } },
      links: [{ kind: 'url', url: 'https://example.com', title: 'Log' }],
      position: 1,
      createdBy: { kind: 'system' },
      createdAt: '',
      updatedAt: '',
      dueAt: '2026-12-01T00:00:00.000Z',
    };
    const prompt = buildAgentPrompt({
      task,
      key: 'WEB-7',
      columns: [{ id: '1', projectId: 'p', boardId: 'b', key: 'todo', name: 'Do zrobienia', color: null, position: 0, isDone: false }],
      instruction: 'Dodaj test',
    });
    expect(prompt).toContain('WEB-7: Napraw logowanie');
    expect(prompt).toContain('Status: Do zrobienia');
    expect(prompt).toContain('Priorytet: wysoki');
    expect(prompt).toContain('Termin: 2026-12-01');
    expect(prompt).toContain('**Ala**: nie działa');
    expect(prompt).toContain('Log — https://example.com');
    expect(prompt).toContain('## Instrukcja\nDodaj test');
  });
});
