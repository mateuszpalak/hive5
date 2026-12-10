import { useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AgentActivityRow, AgentRunEvent } from '@hive/contracts';
import { useWsEvent, useWsTopic } from '@/shell';
import { mergeActivity } from '../activity';
import { agentKeys, useRun, useRunActivity } from '../api';
import { buildTranscript, mergeEvents } from '../transcript';

export function useLiveRun(runId: string, query: ReturnType<typeof useRun>) {
  const [live, setLive] = useState<AgentRunEvent[]>([]);
  const liveRef = useRef(live);
  liveRef.current = live;
  const markRef = useRef(0);
  const qc = useQueryClient();
  const participant = query.data !== undefined && !query.data.run.privateView;
  const activity = useRunActivity(runId, participant);
  const [liveRows, setLiveRows] = useState<ReadonlyMap<string, AgentActivityRow>>(new Map());
  useWsTopic(`agent.run:${runId}`);
  useWsEvent('agent.run.event', (p) => {
    if (p.runId !== runId) return;
    setLive((l) => [...l, p.event]);
    if (p.event.type === 'done' || p.event.type === 'approval_request' || p.event.type === 'status') void query.refetch();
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

  useEffect(() => {
    if (query.isFetching) markRef.current = liveRef.current.length;
  }, [query.isFetching]);
  useEffect(() => {
    setLive((l) => l.slice(markRef.current));
    markRef.current = 0;
  }, [query.dataUpdatedAt]);
  const data = query.data;
  const events = useMemo(
    () =>
      mergeEvents(
        (data?.events ?? []).map((e) => e.data),
        live,
      ),
    [data?.events, live],
  );
  const transcript = useMemo(() => buildTranscript(events), [events]);
  return { participant, activity, rows, events, transcript };
}

export function useStickToBottom(itemCount: number, eventCount: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [itemCount, eventCount]);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  return { scroller, onScroll };
}
