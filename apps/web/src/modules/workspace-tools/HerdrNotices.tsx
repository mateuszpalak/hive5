import { useEffect, useMemo, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { EXTERNAL_WORKSPACE_SOURCES, type ExternalWorkspaceSource } from '@hive/contracts';
import { isLinkOnScreen, noticeIsland, useServerCapability, type IslandNotice } from '@/shell';
import { blockedNotices, useToolSessions } from './tools';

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

export function ToolNoticeWatcher({ source }: { source: ExternalWorkspaceSource }) {
  const herdrServer = useServerCapability('herdr') !== false;
  const { data } = useToolSessions(source, { enabled: source !== 'herdr' || herdrServer });
  useNoticeSync(useMemo(() => (data ? blockedNotices(source, data) : NONE), [source, data]));
  return null;
}

export function LocalNoticeWatcher() {
  return EXTERNAL_WORKSPACE_SOURCES.map((source) => <ToolNoticeWatcher key={source} source={source} />);
}
