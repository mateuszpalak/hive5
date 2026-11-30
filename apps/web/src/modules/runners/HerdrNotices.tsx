import { useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { isLinkOnScreen, noticeIsland, useServerCapability } from '@/shell';
import { blockedNotices, useLocalSessions } from './herdr-live';

/**
 * PLQ-470: a herdr agent that waits for me (`blocked`) gets a Notice Island entry
 * "herdr: <agent> is waiting" that opens its live view; it leaves when the agent no longer waits.
 * Hive5 only points at the question — the person answers it in the agent's TUI.
 */
export function HerdrNoticeWatcher() {
  const herdr = useServerCapability('herdr') !== false;
  const { data } = useLocalSessions({ enabled: herdr });
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const shown = useRef(new Set<string>());
  useEffect(() => {
    const notices = blockedNotices(data ?? []);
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
  }, [data, here]);
  return null;
}
