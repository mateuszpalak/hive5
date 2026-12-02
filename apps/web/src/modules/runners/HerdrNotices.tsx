import { useEffect, useMemo, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { isLinkOnScreen, noticeIsland, useServerCapability, type IslandNotice } from '@/shell';
import { blockedNotices, useLocalSessions } from './herdr-live';
import { blockedOrcaNotices, useOrcaSessions } from './orca';
import { blockedRexNotices, useRexSessions } from './rex';

/**
 * Keep the Notice Island in step with `notices`: a new one is pushed (unless its page is already
 * on screen), one that is no longer there is dismissed.
 */
function useNoticeSync(notices: readonly IslandNotice[]) {
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const shown = useRef(new Set<string>());
  useEffect(() => {
    const waiting = new Set(notices.map((n) => n.key));
    for (const n of notices) {
      if (shown.current.has(n.key)) continue;
      shown.current.add(n.key);
      // already looking at it: nothing to point at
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

/**
 * PLQ-470: a herdr agent that waits for me (`blocked`) gets a Notice Island entry
 * "herdr: <agent> is waiting" that opens its live view; it leaves when the agent no longer waits.
 * Hive5 only points at the question; the person answers it in the agent's TUI.
 */
export function HerdrNoticeWatcher() {
  const herdr = useServerCapability('herdr') !== false;
  const { data } = useLocalSessions({ enabled: herdr });
  useNoticeSync(useMemo(() => (data ? blockedNotices(data) : NONE), [data]));
  return null;
}

/**
 * PLQ-544: the same for Orca: "Orca: <agent> is waiting" opens the read-only preview; the person
 * answers in Orca.
 */
export function OrcaNoticeWatcher() {
  const { data } = useOrcaSessions();
  useNoticeSync(useMemo(() => (data ? blockedOrcaNotices(data) : NONE), [data]));
  return null;
}

/** PLQ-547: the same for Rex: "Rex: <agent> is waiting" opens the session page */
export function RexNoticeWatcher() {
  const { data } = useRexSessions();
  useNoticeSync(useMemo(() => (data ? blockedRexNotices(data) : NONE), [data]));
  return null;
}

/** the module's background part: notices of every external workspace tool */
export function LocalNoticeWatcher() {
  return (
    <>
      <HerdrNoticeWatcher />
      <OrcaNoticeWatcher />
      <RexNoticeWatcher />
    </>
  );
}
