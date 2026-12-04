import { useSyncExternalStore } from 'react';
import { RUN_WAITING_HASH, type HiveNotification } from '@hive/contracts';
import type { IslandNotice, NoticeKind } from '../../module-api';

/**
 * Idea U4. The queue of the Notice Island: things that need me while I'm elsewhere in the app
 * (mentions, DMs and agent replies, approvals and decisions, choice cards, handoff requests).
 * Pure state, no React: the island (NoticeIsland.tsx) renders it, the notification bridge and
 * modules (`noticeIsland` from '@/shell') feed it.
 */

/** the link fragment of "N agent decisions to review" (the agents module's flow report) */
export const AGENT_DECISIONS_HASH = '#agent-decisions';

/** a non-decision notice leaves this long after it was shown, unless I'm reading it */
export const NOTICE_AUTO_DISMISS_MS = 8000;
const MAX_NOTICES = 12;

export interface NoticeState {
  /** oldest first */
  list: readonly IslandNotice[];
  /** the notice the island shows (null = the newest) */
  current: string | null;
  /** the newest arrival to announce once to screen readers (seq changes per arrival) */
  announce: { key: string; text: string; seq: number } | null;
}

let state: NoticeState = { list: [], current: null, announce: null };
let engaged = false;
let seq = 0;
const listeners = new Set<() => void>();
const set = (next: NoticeState) => {
  state = next;
  listeners.forEach((l) => l());
};

const STICKY_KINDS: ReadonlySet<NoticeKind> = new Set(['approval', 'handoff', 'decision', 'choice', 'herdr', 'orca', 'rex']);

/** Is this kind a decision that waits for me (never auto-dismissed)? */
export function isDecisionKind(kind: NoticeKind): boolean {
  return STICKY_KINDS.has(kind);
}

function query(link: string): URLSearchParams {
  const q = link.split('#')[0]!.split('?')[1];
  return new URLSearchParams(q ?? '');
}

/**
 * The island's notice for a server notification, or null when it isn't one of the island's kinds
 * (task, workflow, agent run, reminder, system… keep the toast).
 */
export function noticeFromNotification(n: Pick<HiveNotification, 'id' | 'kind' | 'title' | 'body' | 'link' | 'createdAt'>): IslandNotice | null {
  const link = n.link ?? null;
  const path = link?.split(/[?#]/)[0] ?? '';
  const base = { title: n.title, body: n.body, link, createdAt: n.createdAt };
  if (n.kind === 'mention' || n.kind === 'dm' || n.kind === 'thread') {
    const messageId = link && path.startsWith('/chat/') ? query(link).get('message') : null;
    return { ...base, key: messageId ? `chat:${messageId}` : `n:${n.id}`, kind: n.kind, sticky: false };
  }
  // PLQ-561 (D57): a "Decide and report" flow ended or parked with decisions to review: a plain notice
  // PLQ-617 (D67 e1): a "Wait for me" run finished and waits for the person: a plain notice
  if (n.kind === 'agent' && link?.endsWith(RUN_WAITING_HASH)) return { ...base, key: `waiting:${path}`, kind: 'agent_waiting', sticky: false };
  if (n.kind === 'agent' && link?.endsWith(AGENT_DECISIONS_HASH)) return { ...base, key: `agent-decisions:${path}${query(link).get('item') ?? ''}`, kind: 'agent_decisions', sticky: false };
  if (n.kind !== 'approval') return null;
  // PLQ-432: a choice card / decision request waiting for me: the same key as the chat watcher's notice
  const choiceMessage = link && path.startsWith('/chat/') ? query(link).get('message') : null;
  if (choiceMessage) return { ...base, key: `chat:${choiceMessage}`, kind: 'choice', sticky: true };
  const handoffId = link && path === '/team' ? query(link).get('handoff') : null;
  if (handoffId) return { ...base, key: `handoff:${handoffId}`, kind: 'handoff', sticky: true };
  const run = /^\/agents\/runs\/([^/]+)\/?$/.exec(path);
  if (run) return { ...base, key: `run:${run[1]}`, kind: 'approval', sticky: true };
  return { ...base, key: `n:${n.id}`, kind: 'decision', sticky: true };
}

/** Add (or refresh) a notice. A new one becomes the shown one unless I'm busy with the island. */
export function pushNotice(notice: IslandNotice): void {
  const existing = state.list.find((n) => n.key === notice.key);
  let list: IslandNotice[];
  if (existing) {
    const merged: IslandNotice = {
      ...existing,
      ...notice,
      sticky: existing.sticky || notice.sticky,
      kind: isDecisionKind(existing.kind) && !isDecisionKind(notice.kind) ? existing.kind : notice.kind,
    };
    list = state.list.map((n) => (n.key === notice.key ? merged : n));
  } else {
    list = [...state.list, notice];
    // over the cap: the oldest non-decision goes first, decisions only when nothing else is left
    while (list.length > MAX_NOTICES) {
      const i = list.findIndex((n) => !n.sticky);
      list.splice(i >= 0 ? i : 0, 1);
    }
  }
  const announce = existing ? state.announce : { key: notice.key, text: [notice.title, notice.body].filter(Boolean).join('. '), seq: ++seq };
  // a waiting decision keeps the stage: a plain message queues up behind it (count badge)
  const shown = currentNotice(state);
  const keep = existing || engaged || (shown?.sticky === true && !notice.sticky);
  const current = keep ? (shown && list.some((n) => n.key === shown.key) ? shown.key : null) : notice.key;
  set({ list, current, announce });
}

export function updateNotice(key: string, patch: Partial<Omit<IslandNotice, 'key'>>): void {
  if (!state.list.some((n) => n.key === key)) return;
  set({ ...state, list: state.list.map((n) => (n.key === key ? { ...n, ...patch } : n)) });
}

/** Remove a notice; the island moves on to its neighbour (the next newer one, else the newest). */
export function dismissNotice(key: string): void {
  const i = state.list.findIndex((n) => n.key === key);
  if (i < 0) return;
  const list = state.list.filter((n) => n.key !== key);
  const shown = state.current ?? state.list.at(-1)?.key ?? null;
  const current = shown === key ? (list[i]?.key ?? list.at(-1)?.key ?? null) : state.current;
  set({ ...state, list, current });
}

export function clearNotices(): void {
  set({ list: [], current: null, announce: null });
}

/** Show the next (+1) or previous (-1) notice, wrapping around. */
export function stepNotice(delta: 1 | -1): void {
  const { list } = state;
  if (list.length < 2) return;
  const shown = currentNotice(state);
  const i = list.findIndex((n) => n.key === shown?.key);
  set({ ...state, current: list[(i + delta + list.length) % list.length]!.key });
}

/** While I hover, read or type in the island, new arrivals queue up behind the shown one. */
export function setNoticeEngaged(value: boolean): void {
  engaged = value;
}

export function currentNotice(s: NoticeState): IslandNotice | null {
  return s.list.find((n) => n.key === s.current) ?? s.list.at(-1) ?? null;
}

export function getNoticeState(): NoticeState {
  return state;
}

export function useNoticeState(): NoticeState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
    () => state,
  );
}

/** Module API (`noticeIsland` from '@/shell'). */
export const noticeIsland = { push: pushNotice, update: updateNotice, dismiss: dismissNotice };
