import type { DashboardData, InboxItem } from '@hive/contracts';
import { WATCH_LIST_LIMIT, WATCH_TEXT_LIMIT, waitingItems, type WatchSnapshot } from '@/shell';

const clip = (value: string) => (value.length > WATCH_TEXT_LIMIT ? `${value.slice(0, WATCH_TEXT_LIMIT - 1)}…` : value);
const inApp = (link: string) => (link.startsWith('/') && !link.startsWith('//') ? link.slice(0, 512) : '/dashboard');

export function buildWatchSnapshot(data: DashboardData, inbox: readonly InboxItem[], unread: number, now: Date): WatchSnapshot {
  const waiting = waitingItems(data.decisions)
    .slice(0, WATCH_LIST_LIMIT)
    .map((d) => ({ key: clip(d.key), kind: clip(d.kind), title: clip(d.title), path: inApp(d.link), since: d.createdAt }));
  const agents = (data.counters.agents?.items ?? []).slice(0, WATCH_LIST_LIMIT).map((a) => ({
    id: clip(a.id),
    name: clip(a.name),
    status: a.status,
    path: a.runId ? `/agents/runs/${encodeURIComponent(a.runId)}` : `/agents/${encodeURIComponent(a.id)}`,
  }));
  const notifications = inbox.slice(0, WATCH_LIST_LIMIT).map((n) => ({
    id: clip(n.id),
    title: clip(n.title),
    from: n.from ? clip(n.from.name) : null,
    unread: n.unread,
    at: n.at,
    path: inApp(n.link),
  }));
  return { version: 1, generatedAt: now.toISOString(), waiting, agents, notifications, unread: Math.max(0, Math.trunc(unread)) };
}
