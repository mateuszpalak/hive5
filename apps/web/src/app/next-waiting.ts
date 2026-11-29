import type { DashboardDecision, DashboardDecisionKind } from '@hive/contracts';

/** messages (mentions, DMs) have unread badges and Alt+↑/↓ of their own — ⌘J goes through decisions */
const MESSAGE_KINDS: readonly DashboardDecisionKind[] = ['mention', 'dm'];

type Waiting = Pick<DashboardDecision, 'key' | 'kind' | 'link' | 'createdAt'>;

/** Items waiting for me (approvals, choices, gates, handoffs, pauses …), the oldest first. */
export function waitingItems<T extends Waiting>(decisions: readonly T[]): T[] {
  return decisions.filter((d) => !MESSAGE_KINDS.includes(d.kind)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key));
}

const pathOf = (link: string) => link.split(/[?#]/)[0] ?? link;

/**
 * ⌘J / Ctrl+J: the next waiting item after the one I jumped to last, cycling. When the last one is
 * gone (decided), the item I am looking at counts as the current one; otherwise it starts at the oldest.
 */
export function nextWaiting<T extends Waiting>(decisions: readonly T[], lastKey: string | null, pathname: string): { item: T; index: number; total: number } | null {
  const items = waitingItems(decisions);
  if (!items.length) return null;
  let current = lastKey === null ? -1 : items.findIndex((d) => d.key === lastKey);
  if (current < 0) current = items.findIndex((d) => pathOf(d.link) === pathname);
  const index = (current + 1) % items.length;
  return { item: items[index]!, index, total: items.length };
}
