import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type { AgentRunEvent, AgentStatus, Id } from '@hive/contracts';
import type { AgentMood } from '@/ui/mascots';
import { useWsTopic } from './hooks';

export type { AgentMood };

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
  runId: Id | null;
  live: { mood: AgentMood; at: number } | null;
}

export function effectiveMood(status: AgentStatus | null | undefined, entry: MoodEntry | undefined, now = Date.now()): AgentMood {
  const live = entry?.live;
  if (live && now - live.at < LIVE_MOOD_TTL_MS) return live.mood;
  return moodFromStatus(status);
}

const entries = new Map<Id, MoodEntry>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export function noteAgentStatus(agentId: Id, runId: Id | null | undefined): void {
  entries.set(agentId, { runId: runId ?? entries.get(agentId)?.runId ?? null, live: null });
  emit();
}

export function noteRunEvent(agentId: Id, runId: Id, event: AgentRunEvent, now = Date.now()): void {
  const mood = moodFromRunEvent(event);
  if (!mood) return;
  const prev = entries.get(agentId);
  if (prev?.live?.mood === mood && prev.runId === runId && now - prev.live.at < 500) return;
  entries.set(agentId, { runId, live: { mood, at: now } });
  emit();
}

export function resetAgentMoods(): void {
  entries.clear();
  emit();
}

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
