import { describe, expect, it } from 'vitest';
import { waitingInOrder, type DashboardDecisionKind } from '@hive/contracts';
import { matchesShortcut, SHELL_SHORTCUTS } from '@/lib/shortcuts';
import { nextWaiting } from './next-waiting';

const d = (key: string, kind: DashboardDecisionKind, createdAt: string, link = `/x/${key}`) => ({ key, kind, createdAt, link });

const items = [
  d('c', 'workflow_gate', '2026-11-29T10:03:00Z', '/workflows/runs/c?node=n1'),
  d('m', 'mention', '2026-11-29T10:00:00Z'),
  d('a', 'tool_approval', '2026-11-29T10:01:00Z', '/agents/runs/a'),
  d('b', 'limit_pause', '2026-11-29T10:02:00Z'),
  d('dm', 'dm', '2026-11-29T09:00:00Z'),
];

describe('⌘J: next item waiting for me', () => {
  it('lists decisions without plain messages, in the order of the Needs you page (D190)', () => {
    expect(waitingInOrder(items).map((i) => i.key)).toEqual(['a', 'c', 'b']);
  });

  it('reaches "Plan first" plans waiting for me (PLQ-438)', () => {
    const withPlan = [...items, d('p', 'plan', '2026-11-29T10:04:00Z', '/chat/ch1?c=cv1')];
    expect(waitingInOrder(withPlan).map((i) => i.key)).toEqual(['a', 'c', 'p', 'b']);
    expect(nextWaiting(withPlan, 'c', '/workflows/runs/c')?.item).toMatchObject({ key: 'p', link: '/chat/ch1?c=cv1' });
  });

  it('cycles through the waiting items', () => {
    const first = nextWaiting(items, null, '/dashboard');
    expect(first).toMatchObject({ item: { key: 'a' }, index: 0, total: 3 });
    expect(nextWaiting(items, 'a', '/agents/runs/a')?.item.key).toBe('c');
    expect(nextWaiting(items, 'c', '/workflows/runs/c')?.item.key).toBe('b');
    expect(nextWaiting(items, 'b', '/x/b')?.item.key).toBe('a');
  });

  it('continues after the page I am on when the last item was decided', () => {
    expect(nextWaiting(items, 'gone', '/agents/runs/a')?.item.key).toBe('c');
    expect(nextWaiting(items, null, '/workflows/runs/c')?.item.key).toBe('b');
    expect(nextWaiting(items, 'gone', '/elsewhere')?.item.key).toBe('a');
  });

  it('has nothing to jump to when nothing waits', () => {
    expect(nextWaiting([d('m', 'mention', '2026-11-29T10:00:00Z')], null, '/')).toBeNull();
    expect(nextWaiting([], 'a', '/')).toBeNull();
  });

  it('is bound to ⌘J on macOS and Ctrl+J elsewhere', () => {
    expect(SHELL_SHORTCUTS.some((s) => s.id === 'next-waiting' && s.keys === 'mod+j')).toBe(true);
    const key = { key: 'j', code: 'KeyJ', altKey: false, shiftKey: false };
    expect(matchesShortcut({ ...key, metaKey: true, ctrlKey: false }, 'mod+j', true)).toBe(true);
    expect(matchesShortcut({ ...key, metaKey: false, ctrlKey: true }, 'mod+j', false)).toBe(true);
    expect(matchesShortcut({ ...key, metaKey: false, ctrlKey: true }, 'mod+j', true)).toBe(false);
  });
});
