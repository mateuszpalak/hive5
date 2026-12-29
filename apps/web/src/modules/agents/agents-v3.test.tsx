import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AgentActivityRow } from '@hive/contracts';
import { foldActivity, groupSummary, mergeActivity } from './activity';
import { ActivityView } from './ActivityView';
import { defaultValues } from './AgentForm';
import { GuardsField } from './GuardsField';
import { toAgentBody } from './api';
import { setLocalePreference } from '@/lib/i18n';
import { formatCost, formatTotals } from './format';
import { DailyBars } from './UsagePanel';

let n = 0;
const row = (extra: Partial<AgentActivityRow>): AgentActivityRow => ({
  id: `r${n++}`,
  runId: 'run',
  verb: 'read',
  object: 'src/a.ts',
  outcome: null,
  status: 'ok',
  collapsedKind: null,
  rawRef: { fromSeq: 0, toSeq: 1 },
  startedAt: '2026-11-26T10:00:00Z',
  finishedAt: '2026-11-26T10:00:01Z',
  ...extra,
});

const totals = (extra: Partial<Parameters<typeof formatTotals>[0]> = {}) => ({
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  costPartial: false,
  ...extra,
});

describe('readable activity', () => {
  it('an approval step shows its command in mono, like the Ran step; a question stays prose', () => {
    render(
      <ActivityView
        rows={[
          row({ id: 'b1', verb: 'ran', object: 'git push origin main', status: 'running' }),
          row({ verb: 'asked', object: 'run a command "git push origin main"', status: 'blocked', detail: { forRowId: 'b1' } }),
          row({ verb: 'asked', object: 'Which branch should I use?' }),
        ]}
      />,
    );
    const commands = screen.getAllByText('git push origin main');
    expect(commands).toHaveLength(2);
    for (const c of commands) expect(c.className).toContain('font-mono');
    expect(screen.getByText('run a command', { exact: false }).className).not.toContain('font-mono');
    expect(screen.getByText('Which branch should I use?').className).not.toContain('font-mono');
  });

  it('folds consecutive reads and searches, never failures', () => {
    const rows = [
      row({ collapsedKind: 'read', object: 'src/a.ts' }),
      row({ collapsedKind: 'read', object: 'src/b.ts' }),
      row({ collapsedKind: 'read', object: 'src/c.ts' }),
      row({ verb: 'edited', object: 'src/pay.ts', outcome: '+12 −3', detail: { added: 12, removed: 3 } }),
      row({ verb: 'searched', collapsedKind: 'search', object: 'refund' }),
      row({ verb: 'read', collapsedKind: 'read', object: 'src/x.ts' }),
      row({ verb: 'read', collapsedKind: 'read', object: 'src/missing.ts', status: 'error', outcome: 'ENOENT' }),
      row({ verb: 'read', collapsedKind: 'read', object: 'src/y.ts' }),
    ];
    const items = foldActivity(rows);
    expect(items.map((i) => (i.kind === 'group' ? `group:${i.rows.length}` : i.row.object))).toEqual(['group:3', 'src/pay.ts', 'refund', 'src/x.ts', 'src/missing.ts', 'src/y.ts']);
    expect(items[0]).toMatchObject({ summary: 'Przeczytał 3 pliki' });
    expect(groupSummary('search', [rows[4]!, rows[4]!, rows[4]!, rows[4]!, rows[4]!])).toBe('Szukał 5 razy');
  });

  it('merges live rows in place and appends new ones', () => {
    const a = row({ id: 'a', status: 'running' });
    const b = row({ id: 'b' });
    const merged = mergeActivity(
      [a, b],
      new Map([
        ['a', { ...a, status: 'ok' as const }],
        ['c', row({ id: 'c', verb: 'tested' })],
      ]),
    );
    expect(merged.map((r) => [r.id, r.status])).toEqual([
      ['a', 'ok'],
      ['b', 'ok'],
      ['c', 'ok'],
    ]);
  });

  it('renders rows: verbs, diff stats, prominent failures and expandable groups', () => {
    render(
      <ActivityView
        rows={[
          row({ collapsedKind: 'read', object: 'src/a.ts' }),
          row({ collapsedKind: 'read', object: 'src/b.ts' }),
          row({ verb: 'edited', object: 'src/pay.ts', outcome: '+12 −3', detail: { added: 12, removed: 3 } }),
          row({ verb: 'tested', object: 'npm test', outcome: '2 błędy', status: 'error' }),
        ]}
      />,
    );
    expect(screen.getByText('Edytował')).toBeTruthy();
    expect(screen.getByText('+12')).toBeTruthy();
    expect(screen.getByText('−3')).toBeTruthy();
    expect(screen.getByText('Uruchomił testy')).toBeTruthy();
    expect(screen.getByText('2 błędy')).toBeTruthy();
    expect(screen.getByText('Jeden krok zakończył się błędem')).toBeTruthy();
    const group = screen.getByRole('button', { name: /Przeczytał 2 pliki/ });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(group);
    expect(screen.getAllByText('Przeczytał')).toHaveLength(2);
  });

  it('shows the words the server wrote in the reader language (PLQ-490)', () => {
    const rows = [
      row({
        verb: 'called',
        object: 'task list',
        objectI18n: { key: 'activity.object.taskList' },
        outcome: '2 of 3 done',
        outcomeI18n: { key: 'activity.outcome.todos', params: { done: 2, total: 3 } },
      }),
      row({ verb: 'allowed', object: 'Bash(npm test)', detail: { autonomy: 'auto' } }),
    ];
    const { unmount } = render(<ActivityView rows={rows} />);
    expect(screen.getByText('lista zadań')).toBeTruthy();
    expect(screen.getByText('2 z 3 gotowe')).toBeTruthy();
    expect(screen.getByText(/Zdecydowano automatycznie/)).toBeTruthy();
    unmount();
    setLocalePreference('en');
    try {
      render(<ActivityView rows={rows} />);
      expect(screen.getByText('task list')).toBeTruthy();
      expect(screen.getByText('2 of 3 done')).toBeTruthy();
      expect(screen.getByText(/Decided automatically/)).toBeTruthy();
    } finally {
      setLocalePreference('pl');
    }
  });
});

describe('usage formatting', () => {
  it('uses Polish plurals and decimal commas', () => {
    expect([1, 3, 5, 22].map((x) => formatTotals(totals({ turns: x })).split(' · ')[0])).toEqual(['1 tura', '3 tury', '5 tur', '22 tury']);
    expect(formatCost(0.0421)).toBe('$0,042');
    expect(formatCost(1.5, true)).toBe('≥ $1,50');
    expect(formatTotals(totals())).toBe('Brak zużycia');
    expect(formatTotals(totals({ turns: 2, inputTokens: 1200, outputTokens: 300, costUsd: 0.025 }))).toBe('2 tury · 1,5 tys. tokenów · $0,025');
  });

  it('follows the active language (PLQ-478)', () => {
    setLocalePreference('en');
    try {
      expect(formatCost(0.0421)).toBe('$0.042');
      expect(formatTotals(totals())).toBe('No usage');
      expect(formatTotals(totals({ turns: 2, inputTokens: 1200, outputTokens: 300, costUsd: 0.025 }))).toBe('2 turns · 1.5k tokens · $0.025');
    } finally {
      setLocalePreference('pl');
    }
  });

  it('draws one bar per day', () => {
    render(
      <DailyBars
        days={[
          { day: '2026-11-25', totals: totals() },
          { day: '2026-11-26', totals: totals({ turns: 1, costUsd: 0.5 }) },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Zużycie dzienne (koszt)' }).children).toHaveLength(2);
  });
});

describe('agent form safeguards', () => {
  it('serialises the invocation policy and guards (allowlist only in allowlist mode)', () => {
    const v = defaultValues();
    expect(v.invocationPolicy).toEqual({ mode: 'channel_members', allowlist: [] });
    expect(v.guards).toEqual({ todoContinuation: { enabled: true, maxPerPrompt: 3 }, replyGuard: true, reinjectAfterCompact: true });
    expect(toAgentBody({ ...v, name: 'X', invocationPolicy: { mode: 'owner', allowlist: ['u1'] } }).invocationPolicy).toEqual({ mode: 'owner', allowlist: [] });
    expect(toAgentBody({ ...v, name: 'X', invocationPolicy: { mode: 'allowlist', allowlist: ['u1'] } }).invocationPolicy).toEqual({ mode: 'allowlist', allowlist: ['u1'] });
  });

  it('toggles guard hooks', () => {
    const onChange = vi.fn();
    render(<GuardsField value={defaultValues().guards} onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Zawsze odpowiadaj w czacie' }));
    expect(onChange).toHaveBeenLastCalledWith({ todoContinuation: { enabled: true, maxPerPrompt: 3 }, replyGuard: false, reinjectAfterCompact: true });
    fireEvent.change(screen.getByRole('combobox', { name: 'Ile razy na polecenie' }), { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith({ todoContinuation: { enabled: true, maxPerPrompt: 5 }, replyGuard: true, reinjectAfterCompact: true });
  });
});
