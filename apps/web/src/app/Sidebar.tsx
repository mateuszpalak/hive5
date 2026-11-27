import { useEffect, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Check, ChevronsUpDown, FolderKanban, LogOut, Monitor, Moon, Plus, Search, Settings, Sun, Wifi, WifiOff } from 'lucide-react';
import type { Project } from '@hive/contracts';
import { api } from '@/lib/api';
import { logout } from '@/lib/auth';
import { openCommandPalette } from '@/lib/commands';
import { detectMac, formatShortcut } from '@/lib/shortcuts';
import { usePresence, useWsStatus } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import { useTheme } from '@/lib/theme';
import { ws } from '@/lib/ws';
import { Avatar, Button, cn, Dialog, Field, Input, Menu, Textarea, toast } from '@/ui';
export { SidebarHeading, SidebarItem, SidebarAddButton, SidebarMore, collapseList, useSidebarExpanded } from './sidebar-parts';
import { sidebarSections } from './modules';
import { useSession } from './session';
import { Logo } from './Logo';
import { useSidebarFilter } from './sidebar-filter';
import { SIDEBAR_PANEL_ID, SidebarFilters, sidebarTabId } from './SidebarFilters';
import { SidebarNav } from './TopNav';

function OrgProjectSwitcher() {
  const { org, orgs, projects, project, setOrg, setProject, hasRole } = useSession();
  const [creating, setCreating] = useState(false);
  return (
    <div className="space-y-1 px-2 pt-3">
      <Menu
        items={[
          { type: 'label', label: 'Organizacje' },
          ...orgs.map((o) => ({ label: o.name, icon: o.id === org.id ? <Check /> : <Building2 />, onSelect: () => setOrg(o.id) })),
        ]}
        trigger={(p) => (
          <button {...p} type="button" className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-sidebar-hover">
            <Logo className="size-7" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-base font-extrabold tracking-[-0.01em] text-white">{org.name}</span>
            </span>
            <ChevronsUpDown className="size-4 text-sidebar-muted" />
          </button>
        )}
      />
      <Menu
        items={[
          { label: 'Wszystkie projekty', icon: project === null ? <Check /> : <FolderKanban />, onSelect: () => setProject(null) },
          ...(projects.length ? [{ type: 'separator' as const }] : []),
          ...projects.map((p) => ({ label: p.name, icon: p.id === project?.id ? <Check /> : <FolderKanban />, onSelect: () => setProject(p.id) })),
          ...(hasRole('admin') ? [{ type: 'separator' as const }, { label: 'Nowy projekt…', icon: <Plus />, onSelect: () => setCreating(true) }] : []),
        ]}
        trigger={(p) => (
          <button {...p} type="button" className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm text-sidebar-fg hover:bg-sidebar-hover">
            <FolderKanban className="size-4 text-sidebar-muted" />
            <span className="min-w-0 flex-1 truncate">{project?.name ?? 'Wszystkie projekty'}</span>
            <ChevronsUpDown className="size-3.5 text-sidebar-muted" />
          </button>
        )}
      />
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

export function CreateProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org, setProject } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<{ project: Project }>('/api/projects', { name, description }),
    onSuccess: ({ project }) => {
      void qc.invalidateQueries({ queryKey: coreKeys.projects(org.id) });
      setProject(project.id);
      toast.success(`Utworzono projekt ${project.name}`);
      setName('');
      setDescription('');
      onClose();
    },
    onError: (err) => toast.error('Nie udało się utworzyć projektu', { description: (err as Error).message }),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Nowy projekt"
      description="Projekt grupuje repozytorium, zadania, workflow i wiedzę."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>
            Utwórz
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Nazwa">{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} placeholder="np. Sklep internetowy" data-autofocus />}</Field>
        <Field label="Opis">{(p) => <Textarea {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

function UserFooter() {
  const { user } = useSession();
  const presence = usePresence(user.id);
  const status = useWsStatus();
  const [theme, setTheme] = useTheme();
  const qc = useQueryClient();
  const navigate = useNavigate();
  return (
    <div className="flex items-center gap-1 border-t border-white/5 p-2">
      <Menu
        items={[
          { type: 'label', label: user.email },
          { label: 'Ustawienia', icon: <Settings />, onSelect: () => void navigate({ to: '/settings' }) },
          { type: 'separator' },
          { label: 'Jasny motyw', icon: theme === 'light' ? <Check /> : <Sun />, onSelect: () => setTheme('light') },
          { label: 'Ciemny motyw', icon: theme === 'dark' ? <Check /> : <Moon />, onSelect: () => setTheme('dark') },
          { label: 'Systemowy', icon: theme === 'system' ? <Check /> : <Monitor />, onSelect: () => setTheme('system') },
          { type: 'separator' },
          {
            label: 'Wyloguj',
            icon: <LogOut />,
            danger: true,
            onSelect: () =>
              void logout().then(() => {
                ws.stop();
                qc.setQueryData(coreKeys.me, null);
                qc.clear();
              }),
          },
        ]}
        trigger={(p) => (
          <button {...p} type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-sidebar-hover">
            <Avatar name={user.name} src={user.avatarUrl} size="sm" status={presence === 'offline' ? 'online' : presence} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-fg">{user.name}</span>
          </button>
        )}
      />
      <span
        title={status === 'open' ? 'Połączono' : 'Brak połączenia — ponawiam…'}
        className={cn('grid size-8 place-items-center', status === 'open' ? 'text-sidebar-muted' : 'text-warning')}
      >
        {status === 'open' ? <Wifi className="size-4" /> : <WifiOff className="size-4 animate-pulse" />}
      </span>
    </div>
  );
}

const IS_MAC = detectMac();

/** Opens the ⌘K palette — discoverable entry point for people who don't know the shortcut. */
function SearchButton() {
  return (
    <div className="px-2 pt-2">
      <button
        type="button"
        onClick={() => openCommandPalette('search')}
        className="flex w-full items-center gap-2 rounded-lg bg-white/5 px-2 py-1.5 text-left text-sm text-sidebar-muted transition-colors hover:bg-sidebar-hover hover:text-sidebar-fg"
      >
        <Search className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Szukaj i przechodź…</span>
        <kbd className="hidden font-sans text-[11px] text-sidebar-muted md:inline">{formatShortcut('mod+k', IS_MAC)}</kbd>
      </button>
    </div>
  );
}

/** true while the element scrolls and its end is out of view — drives the „more below” fade */
function useMoreBelow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);
  return [ref, more] as const;
}

/** Left sidebar: org/project switcher, search, filter switch, module sections (channels, DMs, agents …), main navigation, user footer. */
export function Sidebar({ className }: { className?: string }) {
  const [sectionsRef, moreBelow] = useMoreBelow<HTMLElement>();
  const [filter] = useSidebarFilter();
  const sections = sidebarSections.filter((s) => filter === 'all' || s.filters?.includes(filter));
  return (
    <aside className={cn('flex h-full w-64 flex-col bg-sidebar text-sidebar-fg', className)}>
      {/* macOS desktop: room for the traffic lights + a handle to drag the window (styles.css) */}
      <div className="titlebar-inset" data-tauri-drag-region />
      <OrgProjectSwitcher />
      <SearchButton />
      <SidebarFilters />
      <nav
        ref={sectionsRef}
        aria-label="Rozmowy"
        data-more-below={moreBelow || undefined}
        className={cn(
          'mt-2 min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-3 scrollbar-thin',
          // sections continue below the fold (e.g. Agenci): fade the edge so the list doesn't read as ending there
          moreBelow && '[mask-image:linear-gradient(to_bottom,#000_calc(100%-3rem),transparent)]',
        )}
      >
        <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={sidebarTabId(filter)} className="space-y-4">
          {sections.map(({ id, component: Section }) => (
            <Section key={id} />
          ))}
        </div>
      </nav>
      <SidebarNav />
      <UserFooter />
    </aside>
  );
}

