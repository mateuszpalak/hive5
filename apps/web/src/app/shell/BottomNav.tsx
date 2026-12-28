import { useEffect, useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { Check, ChevronsUpDown, Ellipsis, FolderKanban } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { useSoftKeyboardOpen } from '@/lib/soft-keyboard';
import { Avatar, CountBadge, cn, Menu, usePresence, type MenuItem } from '@/ui';
import { useSession } from '../session';
import { ORG_ROLE_LABEL } from '../profile/format';
import { orgMenuItems } from '../org-menu';
import { shellMessages } from '../messages';
import { footerNavItems, mainNavItems, moreEntries, splitBottomNav, useNavItems, type MoreEntry } from './nav';
import { LimitMeters } from './LimitMeters';

function useActive(to: string): boolean {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return pathname === to || pathname.startsWith(`${to}/`);
}

function EntryBadge({ useBadge, tone, label, className }: { useBadge: () => number; tone: NavItem['badgeTone']; label: NavItem['badgeLabel']; className?: string }) {
  const count = useBadge();
  if (count <= 0) return null;
  return (
    <>
      <span aria-hidden={label ? true : undefined} className={cn('inline-flex', className)}>
        {tone === 'waiting' ? (
          <span className="rounded-xs bg-waiting px-1.5 py-px font-mono text-xs leading-4 font-medium text-on-waiting tabular-nums">{count > 99 ? '99+' : count}</span>
        ) : (
          <CountBadge count={count} tone={tone === 'quiet' ? 'quiet' : 'solid'} />
        )}
      </span>
      {label && <span className="sr-only">{label(count)}</span>}
    </>
  );
}

function BottomNavLink({ item }: { item: NavItem }) {
  const active = useActive(item.to);
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      aria-current={active ? 'page' : undefined}
      className={cn('relative flex min-h-touch min-w-0 flex-1 flex-col items-center justify-center gap-[3px] px-1 text-xs', active ? 'font-medium text-ink' : 'text-muted')}
    >
      <Icon className="size-[21px]" strokeWidth={1.8} aria-hidden />
      <span className="max-w-full truncate">{item.shortLabel ?? item.label}</span>
      {item.useBadge && <EntryBadge useBadge={item.useBadge} tone={item.badgeTone} label={item.badgeLabel} className="absolute top-1 left-1/2 ml-1.5" />}
    </Link>
  );
}

function SwitchMenu() {
  const { org, orgs, projects, project, setOrg, setProject } = useSession();
  const items: MenuItem[] = [
    ...(orgs.length > 1 ? [...orgMenuItems(orgs, org, setOrg), { type: 'separator' as const }] : []),
    { label: shellMessages.t('sidebar.allProjects'), icon: project === null ? <Check /> : <FolderKanban />, onSelect: () => setProject(null) },
    ...projects.map((p) => ({ label: p.name, icon: p.id === project?.id ? <Check /> : <FolderKanban />, onSelect: () => setProject(p.id) })),
  ];
  return (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <button
          {...p}
          type="button"
          title={shellMessages.t('nav.switchHint')}
          aria-label={shellMessages.t('nav.switchHint')}
          className="flex min-h-touch shrink-0 items-center gap-1 rounded-sm px-2 text-xs text-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {shellMessages.t('nav.switch')}
          <ChevronsUpDown className="size-3.5 text-subtle" aria-hidden />
        </button>
      )}
    />
  );
}

function ProfileRow({ onNavigate }: { onNavigate: () => void }) {
  const { user, org, project } = useSession();
  return (
    <div className="flex items-center gap-1 border-b border-line pb-3.5">
      <Link
        to="/people/$userId"
        params={{ userId: user.id }}
        onClick={onNavigate}
        aria-label={shellMessages.t('nav.myProfileOf', { name: user.name })}
        title={shellMessages.t('nav.myProfile')}
        className="flex min-h-touch min-w-0 flex-1 items-center gap-3 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <Avatar name={user.name} src={user.avatarUrl} size="lg" />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate font-semibold text-ink">{user.name}</span>
          <span className="block truncate text-xs text-muted">{[ORG_ROLE_LABEL[org.role], org.name, project?.name ?? shellMessages.t('sidebar.allProjects')].join(' · ')}</span>
        </span>
      </Link>
      <SwitchMenu />
    </div>
  );
}

function MoreLink({ entry, onNavigate }: { entry: MoreEntry; onNavigate: () => void }) {
  const active = useActive(entry.to);
  const Icon = entry.icon;
  return (
    <Link
      to={entry.to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-21 flex-col items-center justify-center gap-1.5 rounded-xl border px-2 text-xs',
        active ? 'border-line-strong bg-selected text-ink' : 'border-line bg-bg text-ink',
      )}
    >
      <Icon className="size-[21px]" strokeWidth={1.7} aria-hidden />
      <span className="max-w-full truncate">{entry.label}</span>
      {entry.useBadge && <EntryBadge useBadge={entry.useBadge} tone={entry.badgeTone} label={entry.badgeLabel} className="absolute top-2 right-2" />}
    </Link>
  );
}

function MoreSheet({ entries, open, onClose }: { entries: MoreEntry[]; open: boolean; onClose: () => void }) {
  const presence = usePresence(open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!presence.mounted) return null;
  return (
    <div ref={presence.ref} inert={!open} className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={shellMessages.t('nav.more')}>
      <button type="button" data-state={presence.state} aria-label={shellMessages.t('close')} className="absolute inset-0 motion-fade bg-black/55" onClick={onClose} />
      <div data-state={presence.state} className="absolute inset-x-0 bottom-0 motion-sheet rounded-t-[18px] border-t border-line-strong bg-panel px-4 pt-2 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
        <div aria-hidden className="mx-auto mb-3.5 h-1 w-9 rounded-full bg-line-strong" />
        <ProfileRow onNavigate={onClose} />
        <ul className="grid grid-cols-3 gap-2 py-3.5">
          {entries.map((entry) => (
            <li key={entry.to}>
              <MoreLink entry={entry} onNavigate={onClose} />
            </li>
          ))}
        </ul>
        <LimitMeters boxed />
      </div>
    </div>
  );
}

export function BottomNav() {
  const [open, setOpen] = useState(false);
  const keyboard = useSoftKeyboardOpen();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const { user } = useSession();
  const items = useNavItems();
  const { primary, more } = splitBottomNav([...mainNavItems(items), ...footerNavItems(items)]);
  const entries = moreEntries(more);
  const moreActive = pathname === `/people/${user.id}` || entries.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));
  useEffect(() => setOpen(false), [pathname]);
  return (
    <>
      <nav
        aria-label={shellMessages.t('nav.main')}
        data-bottom-nav
        className={cn('flex shrink-0 border-t border-line bg-panel px-1.5 pt-1.5 pb-[max(env(safe-area-inset-bottom),0.375rem)] md:hidden', keyboard && 'hidden')}
      >
        {primary.map((item) => (
          <BottomNavLink key={item.to} item={item} />
        ))}
        {entries.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            className={cn('relative flex min-h-touch min-w-0 flex-1 flex-col items-center justify-center gap-[3px] px-1 text-xs', moreActive || open ? 'font-medium text-ink' : 'text-muted')}
            onClick={() => setOpen((v) => !v)}
          >
            <Ellipsis className="size-[21px]" strokeWidth={1.8} aria-hidden />
            <span>{shellMessages.t('nav.more')}</span>
          </button>
        )}
      </nav>
      <MoreSheet entries={entries} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
