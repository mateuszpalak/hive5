import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { onOpenShortcutsHelp, openCommandPalette, openShortcutsHelp } from '@/lib/commands';
import { touchRecent } from '@/lib/recents';
import { detectMac, isModalOpen, matchesShortcut, OTHER_SHORTCUTS, SHELL_SHORTCUTS, shortcutGroupLabel, shortcutLabel, type ShortcutGroup } from '@/lib/shortcuts';
import { platform } from '@/platform';
import { Dialog, toast } from '@/ui';
import { ShortcutKeys, useNavigateTo } from './CommandPalette';
import { nextWaiting } from './next-waiting';
import { useSession } from './session';
import { togglePanelCollapsed } from './shell/layout';
import { dashboardFetcher } from './module-provided';
import { statusDashboardKey } from './status-bar/data';
import { shellMessages } from './messages';

const IS_MAC = detectMac();
const SETTINGS_PATH = '/settings';

export function GlobalShortcuts() {
  const { org, user, project } = useSession();
  const projectId = project?.id ?? null;
  const qc = useQueryClient();
  const lastWaiting = useRef<string | null>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigateTo = useNavigateTo();

  const state = useRef({ pathname, navigateTo, userId: user.id, orgId: org.id, projectId, qc });
  state.current = { pathname, navigateTo, userId: user.id, orgId: org.id, projectId, qc };

  useEffect(() => platform.onOpenSettings(() => state.current.navigateTo(SETTINGS_PATH)), []);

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
        togglePanelCollapsed(s.userId);
        return;
      }
      if (matchesShortcut(e, 'mod+,', IS_MAC)) {
        e.preventDefault();
        s.navigateTo(SETTINGS_PATH);
        return;
      }
      if (matchesShortcut(e, 'mod+j', IS_MAC)) {
        e.preventDefault();
        const fetchDashboard = dashboardFetcher();
        if (!fetchDashboard) {
          toast.info(shellMessages.t('shortcuts.nothingWaiting'));
          return;
        }
        void s.qc
          .fetchQuery({ queryKey: statusDashboardKey(s.orgId, s.projectId), queryFn: () => fetchDashboard(s.projectId), staleTime: 15_000 })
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
