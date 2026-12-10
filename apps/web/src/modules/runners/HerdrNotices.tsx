import { useEffect, useMemo, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { isLinkOnScreen, noticeIsland, useServerCapability, type IslandNotice } from '@/shell';
import { blockedNotices, useLocalSessions } from './herdr-live';
import { blockedOrcaNotices, useOrcaSessions } from './orca';
import { blockedRexNotices, useRexSessions } from './rex';

function useNoticeSync(notices: readonly IslandNotice[]) {
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const shown = useRef(new Set<string>());
  useEffect(() => {
    const waiting = new Set(notices.map((n) => n.key));
    for (const n of notices) {
      if (shown.current.has(n.key)) continue;
      shown.current.add(n.key);
      if (!isLinkOnScreen(n.link, here)) noticeIsland.push(n);
    }
    for (const key of [...shown.current]) {
      if (waiting.has(key)) continue;
      shown.current.delete(key);
      noticeIsland.dismiss(key);
    }
  }, [notices, here]);
}

const NONE: readonly IslandNotice[] = [];

export function HerdrNoticeWatcher() {
  const herdr = useServerCapability('herdr') !== false;
  const { data } = useLocalSessions({ enabled: herdr });
  useNoticeSync(useMemo(() => (data ? blockedNotices(data) : NONE), [data]));
  return null;
}

export function OrcaNoticeWatcher() {
  const { data } = useOrcaSessions();
  useNoticeSync(useMemo(() => (data ? blockedOrcaNotices(data) : NONE), [data]));
  return null;
}

export function RexNoticeWatcher() {
  const { data } = useRexSessions();
  useNoticeSync(useMemo(() => (data ? blockedRexNotices(data) : NONE), [data]));
  return null;
}

export function LocalNoticeWatcher() {
  return (
    <>
      <HerdrNoticeWatcher />
      <OrcaNoticeWatcher />
      <RexNoticeWatcher />
    </>
  );
}
