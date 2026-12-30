import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type UIEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AgentActivityRow } from '@hive/contracts';
import { useWsEvent, useWsTopic } from '@/shell';
import { mergeActivity } from '../activity';
import { agentKeys, useRun, useRunActivity } from '../api';
import { buildTranscript, mergeEvents, persistedTail } from '../transcript';
import { createLiveEvents } from './live-events';

export function useLiveRun(runId: string, query: ReturnType<typeof useRun>) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new run gets its own empty buffer
  const liveEvents = useMemo(() => createLiveEvents(), [runId]);
  useEffect(() => liveEvents.dispose, [liveEvents]);
  const live = useSyncExternalStore(liveEvents.subscribe, liveEvents.snapshot);
  const qc = useQueryClient();
  const participant = query.data !== undefined && !query.data.run.privateView;
  const activity = useRunActivity(runId, participant);
  const [liveRows, setLiveRows] = useState<ReadonlyMap<string, AgentActivityRow>>(new Map());
  useWsTopic(`agent.run:${runId}`);
  useWsEvent('agent.run.event', (p) => {
    if (p.runId !== runId) return;
    liveEvents.push(p.event);
    if (p.event.type === 'done' || p.event.type === 'approval_request' || p.event.type === 'status') {
      liveEvents.flush();
      void query.refetch();
    }
    if (p.event.type === 'done') void qc.invalidateQueries({ queryKey: agentKeys.runUsage(runId) });
  });
  useWsEvent('agent.activity.row', (p) => {
    if (p.runId !== runId) return;
    setLiveRows((m) => new Map(m).set(p.row.id, p.row));
  });
  useWsEvent('agent.usage.recorded', (p) => {
    if (p.usage.runId === runId) void qc.invalidateQueries({ queryKey: agentKeys.runUsage(runId) });
  });
  const rows = useMemo(() => mergeActivity(activity.data ?? [], liveRows), [activity.data, liveRows]);
  useWsEvent('agent.approval.decided', (p) => {
    if (p.approval.runId === runId) void query.refetch();
  });

  useLayoutEffect(() => {
    if (query.isFetching) liveEvents.markRefetchStart();
  }, [query.isFetching, liveEvents]);
  useLayoutEffect(() => {
    liveEvents.dropRefetched();
  }, [query.dataUpdatedAt, liveEvents]);
  const persistedRows = query.data?.events;
  const persisted = useMemo(() => (persistedRows ?? []).map((e) => e.data), [persistedRows]);
  const tail = useMemo(() => persistedTail(persisted), [persisted]);
  const events = useMemo(() => mergeEvents(persisted, live, tail), [persisted, live, tail]);
  const transcript = useMemo(() => buildTranscript(events), [events]);
  return { participant, activity, rows, transcript };
}

export function useStickToBottom(content: unknown, shown = true) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [content, shown]);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  const letGo = () => {
    stick.current = false;
  };
  return { scroller, onScroll, letGo };
}
