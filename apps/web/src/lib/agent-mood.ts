import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type { AgentRunEvent, AgentStatus, Id } from '@hive/contracts';
import type { AgentMood } from '@/ui/mascots';
import { useWsTopic } from './hooks';

export type { AgentMood };

/**
 * W2 — the living mascot: what the plush bee of an agent is doing right now.
 *
 * The coarse state comes from the agent's status (org-wide `agent.status.changed`); while a run streams
 * (`agent.run.event` on the run topic) the finer moods take over for a few seconds: thinking, typing
 * text, working with tools. A status change always wins and clears them.
 */
/** how long a run-event mood holds without a new event before the status mood shows again */
export const LIVE_MOOD_TTL_MS = 4_000;

export function moodFromStatus(status: AgentStatus | null | undefined): AgentMood {
  if (status === 'working') return 'thinking';
  if (status === 'blocked') return 'waiting';
  if (status === 'done') return 'done';
  return 'idle';
}

export function moodFromRunEvent(event: AgentRunEvent): AgentMood | null {
  switch (event.type) {
    case 'thinking':
      return 'thinking';
    case 'text_delta':
    case 'message':
      return 'typing';
    case 'tool_use':
    case 'tool_result':
      return 'working';
    case 'approval_request':
      return 'waiting';
    case 'status':
      return event.status === 'blocked' ? 'waiting' : event.status === 'running' ? 'thinking' : null;
    case 'done':
      return event.status === 'succeeded' ? 'done' : 'idle';
    default:
      return null;
  }
}

export interface MoodEntry {
  /** the run the status change was about (lets a focused avatar follow its live stream) */
  runId: Id | null;
  live: { mood: AgentMood; at: number } | null;
}

/** what to show: a fresh run-event mood, else the status mood */
export function effectiveMood(status: AgentStatus | null | undefined, entry: MoodEntry | undefined, now = Date.now()): AgentMood {
  const live = entry?.live;
  if (live && now - live.at < LIVE_MOOD_TTL_MS) return live.mood;
  return moodFromStatus(status);
}

// ---- store ----------------------------------------------------------------------------------

const entries = new Map<Id, MoodEntry>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** `agent.status.changed`: remember the run, drop the finer mood (the status is the news now) */
export function noteAgentStatus(agentId: Id, runId: Id | null | undefined): void {
  entries.set(agentId, { runId: runId ?? entries.get(agentId)?.runId ?? null, live: null });
  emit();
}

/** `agent.run.event`: a finer mood for a few seconds */
export function noteRunEvent(agentId: Id, runId: Id, event: AgentRunEvent, now = Date.now()): void {
  const mood = moodFromRunEvent(event);
  if (!mood) return;
  const prev = entries.get(agentId);
  if (prev?.live?.mood === mood && prev.runId === runId && now - prev.live.at < 500) return; // a burst of text deltas: one update
  entries.set(agentId, { runId, live: { mood, at: now } });
  emit();
}

/** tests */
export function resetAgentMoods(): void {
  entries.clear();
  emit();
}

/**
 * The mood of one agent, for the avatar in focus (agent page header, run page, profile card). While
 * the agent works it listens to its run's live stream (`runId`, or the run of the last status change).
 */
export function useAgentMood(agentId: Id | null | undefined, status: AgentStatus | null | undefined, runId?: Id | null): AgentMood {
  const entry = useSyncExternalStore(
    subscribe,
    () => (agentId ? entries.get(agentId) : undefined),
    () => undefined,
  );
  const run = runId ?? entry?.runId ?? null;
  useWsTopic(status === 'working' || status === 'blocked' ? (run ? `agent.run:${run}` : null) : null);
  const [, expire] = useReducer((n: number) => n + 1, 0);
  const liveAt = entry?.live?.at;
  useEffect(() => {
    if (!liveAt) return;
    const left = LIVE_MOOD_TTL_MS - (Date.now() - liveAt);
    if (left <= 0) return;
    const t = setTimeout(expire, left + 20);
    return () => clearTimeout(t);
  }, [liveAt]);
  return effectiveMood(status, entry);
}
