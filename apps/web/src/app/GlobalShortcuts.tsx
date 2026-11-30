import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { clientId, startActivityHeartbeat } from '@/lib/activity';
import { api } from '@/lib/api';
import { onOpenShortcutsHelp, openCommandPalette, openShortcutsHelp } from '@/lib/commands';
import { adjacentUnread, channelIdFromPath, hasUnread, sidebarOrder } from '@/lib/palette';
import { touchRecent } from '@/lib/recents';
import { detectMac, editableHasText, isEditableTarget, isModalOpen, matchesShortcut, OTHER_SHORTCUTS, SHELL_SHORTCUTS, shortcutGroupLabel, shortcutLabel, type ShortcutGroup } from '@/lib/shortcuts';
import { ws } from '@/lib/ws';
import { Dialog, toast } from '@/ui';
import { ShortcutKeys, useNavigateTo } from './CommandPalette';
import { nextWaiting } from './next-waiting';
import { useChatChannels, useMarkChannelRead } from './palette-data';
import { useSession } from './session';
import { toggleSidebarCollapsed } from './shell-layout';
import { toggleRightSidebar } from './right-panel';
import { fetchStatusDashboard, statusDashboardKey } from './status-bar/data';
import { shellMessages } from './messages';

const IS_MAC = detectMac();

/**
 * Global keyboard shortcuts of the shell (PLAN §15.1 p.1):
 * ⌘K palette · ⇧⌘K new message · Alt+↑/↓ previous/next unread conversation · Esc mark the open
 * conversation as read · ⌘J next item waiting for me (cycling) · ⌘\ show / hide the section sidebar · ⌥⌘\ show / hide the screen's right panel · ⌘/ shortcuts help. On Windows/Linux ⌘ is Ctrl.
 */
export function GlobalShortcuts() {
  const { org, project, user } = useSession();
  const qc = useQueryClient();
  const lastWaiting = useRef<string | null>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigateTo = useNavigateTo();
  const channels = useChatChannels();
  const markRead = useMarkChannelRead();

  // the handler reads the latest values without re-binding on every render
  const state = useRef({ pathname, channels: channels.data, projectId: project?.id ?? null, navigateTo, markRead, userId: user.id, orgId: org.id, qc });
  state.current = { pathname, channels: channels.data, projectId: project?.id ?? null, navigateTo, markRead, userId: user.id, orgId: org.id, qc };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const s = state.current;
      if (matchesShortcut(e, 'mod+shift+k', IS_MAC)) {
        e.preventDefault();
        openCommandPalette('new-message');
        return;
      }
      if (matchesShortcut(e, 'mod+k', IS_MAC)) {
        e.preventDefault();
        openCommandPalette('search');
        return;
      }
      if (matchesShortcut(e, 'mod+/', IS_MAC)) {
        e.preventDefault();
        openShortcutsHelp();
        return;
      }
      if (isModalOpen()) return;
      if (matchesShortcut(e, 'mod+alt+\\', IS_MAC)) {
        e.preventDefault();
        toggleRightSidebar(s.userId);
        return;
      }
      if (matchesShortcut(e, 'mod+\\', IS_MAC)) {
        e.preventDefault();
        toggleSidebarCollapsed(s.userId);
        return;
      }
      if (matchesShortcut(e, 'mod+j', IS_MAC)) {
        e.preventDefault();
        void s.qc
          .fetchQuery({ queryKey: statusDashboardKey(s.orgId), queryFn: fetchStatusDashboard, staleTime: 15_000 })
          .then((data) => {
            const next = nextWaiting(data.decisions, lastWaiting.current, state.current.pathname);
            if (!next) {
              lastWaiting.current = null;
              toast.info(shellMessages.t('shortcuts.nothingWaiting'));
              return;
            }
            lastWaiting.current = next.item.key;
            state.current.navigateTo(next.item.link);
          })
          .catch(() => toast.error(shellMessages.t('shortcuts.waitingFailed')));
        return;
      }
      const up = matchesShortcut(e, 'alt+arrowup', IS_MAC);
      if (up || matchesShortcut(e, 'alt+arrowdown', IS_MAC)) {
        // in editors outside the chat ⌥↑/⌥↓ keep their text meaning (macOS: paragraph jump)
        if (isEditableTarget(e.target) && !s.pathname.startsWith('/chat')) return;
        e.preventDefault();
        const list = sidebarOrder(s.channels ?? [], s.projectId);
        const target = adjacentUnread(list, channelIdFromPath(s.pathname), up ? -1 : 1);
        if (target) s.navigateTo(`/chat/${target.id}`);
        else toast.info(shellMessages.t('shortcuts.noUnread'));
        return;
      }
      if (matchesShortcut(e, 'escape', IS_MAC)) {
        const channelId = channelIdFromPath(s.pathname);
        if (!channelId || editableHasText(e.target)) return;
        const channel = s.channels?.find((c) => c.id === channelId);
        if (!channel || !hasUnread(channel)) return;
        void s.markRead(channelId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return <ShortcutsHelpHost />;
}

/** Remember entity pages (channels, tasks, documents …) as recent places for the palette. */
export function RecentsTracker() {
  const { org } = useSession();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => touchRecent(org.id, pathname), [org.id, pathname]);
  return null;
}

/**
 * Activity heartbeat (PLAN §15.1 p.6): reports this window as actively used, so the server can hold
 * native notifications back on my other devices; also keeps WS presence (online / away) current.
 */
export function ActivityHeartbeat() {
  useEffect(
    () =>
      startActivityHeartbeat({
        heartbeat: () => void api.post('/api/chat/activity', { clientId }).catch(() => {}),
        presence: (status) => ws.send({ t: 'presence', status }),
        onReconnect: (fn) => {
          let prev = ws.status;
          return ws.onStatus(() => {
            if (ws.status === 'open' && prev !== 'open') fn();
            prev = ws.status;
          });
        },
      }),
    [],
  );
  return null;
}

function ShortcutsHelpHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenShortcutsHelp(() => setOpen((v) => !v)), []);
  return <ShortcutsDialog open={open} onClose={() => setOpen(false)} />;
}

const GROUP_ORDER: ShortcutGroup[] = ['navigation', 'chat', 'general'];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const all = [...SHELL_SHORTCUTS, ...OTHER_SHORTCUTS];
  return (
    <Dialog open={open} onClose={onClose} title={shellMessages.t('shortcuts.title')} description={IS_MAC ? undefined : shellMessages.t('shortcuts.macHint')} size="md">
      <div className="space-y-5">
        {GROUP_ORDER.map((group) => (
          <section key={group}>
            <h3 className="mb-1.5 text-xs font-medium tracking-wide text-subtle uppercase">{shortcutGroupLabel(group)}</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {all
                .filter((s) => s.group === group)
                .map((s) => (
                  <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">{shortcutLabel(s.id)}</span>
                    <ShortcutKeys keys={s.keys} />
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
