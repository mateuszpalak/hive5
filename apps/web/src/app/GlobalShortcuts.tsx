import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { onOpenShortcutsHelp, openCommandPalette, openShortcutsHelp } from '@/lib/commands';
import { touchRecent } from '@/lib/recents';
import { detectMac, isModalOpen, matchesShortcut, OTHER_SHORTCUTS, SHELL_SHORTCUTS, shortcutGroupLabel, shortcutLabel, type ShortcutGroup } from '@/lib/shortcuts';
import { Dialog, toast } from '@/ui';
import { ShortcutKeys, useNavigateTo } from './CommandPalette';
import { nextWaiting } from './next-waiting';
import { useSession } from './session';
import { toggleSidebarCollapsed } from './shell-layout';
import { fetchStatusDashboard, statusDashboardKey } from './status-bar/data';
import { shellMessages } from './messages';

const IS_MAC = detectMac();

/**
 * Global keyboard shortcuts of the shell (PLAN §15.1 p.1):
 * ⌘K palette · ⇧⌘K new message · ⌘J next item waiting for me (cycling) · ⌘\ expand / collapse the
 * sidebar · ⌘/ shortcuts help. On Windows/Linux ⌘ is Ctrl. PLQ-635: the chat module handles its own
 * shortcuts (Alt+↑/↓ previous / next unread conversation, Esc marks the open conversation as read).
 */
export function GlobalShortcuts() {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const lastWaiting = useRef<string | null>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigateTo = useNavigateTo();

  // the handler reads the latest values without re-binding on every render
  const state = useRef({ pathname, navigateTo, userId: user.id, orgId: org.id, qc });
  state.current = { pathname, navigateTo, userId: user.id, orgId: org.id, qc };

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
