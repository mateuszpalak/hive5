import { useEffect, useMemo, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { Bell, CircleUser, FlaskConical, FolderKanban, Keyboard, Languages, LifeBuoy, Monitor, Moon, Palette, Sparkles, Sun, User as UserIcon, Users } from 'lucide-react';
import { freeText, parseChatSearch } from '@hive/contracts';
import type { PaletteCommand, PaletteSourceInput } from '@/module-api';
import { useRegisteredPaletteCommands, openShortcutsHelp } from '@/lib/commands';
import { GROUP, type PaletteItem } from '@/lib/palette';
import { paletteSourceModule, paletteSources } from '@/lib/provides';
import { useModulesOff } from '@/lib/org-modules';
import type { ThemePreference } from '@hive/contracts';
import { useTheme } from '@/lib/theme';
import { hasSearchInput, type ChatSearchQuery } from '@/lib/search-chips';
import { webModules } from './modules';
import { useSession } from './session';
import { useNavItems } from './TopNav';
import { type LocalePreference } from '@/lib/i18n';
import { shellMessages } from './messages';
import { whatsNewMessages } from './whats-new/messages';
import { APP_VERSION } from './whats-new/version';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const THEMES: { id: ThemePreference; icon: typeof Sun }[] = [
  { id: 'light', icon: Sun },
  { id: 'dark', icon: Moon },
  { id: 'system', icon: Monitor },
];

const LANGUAGES: LocalePreference[] = ['en', 'pl', 'system'];

export const SETTINGS_PAGES: { tab: 'profile' | 'appearance' | 'notifications' | 'projects' | 'org' | 'experimental'; keywords: string[]; icon: typeof Sun }[] = [
  { tab: 'profile', keywords: ['konto', 'motyw', 'wygląd', 'account', 'profile'], icon: UserIcon },
  { tab: 'appearance', keywords: ['motyw', 'dymki', 'tapeta', 'rozmiar tekstu', 'gęstość', 'czat', 'język', 'theme', 'language', 'appearance'], icon: Palette },
  { tab: 'notifications', keywords: ['dźwięk', 'wyciszenie', 'alerty', 'notifications', 'sound'], icon: Bell },
  { tab: 'projects', keywords: ['repozytorium', 'github', 'repository', 'projects'], icon: FolderKanban },
  { tab: 'org', keywords: ['członkowie', 'role', 'zespół', 'members', 'team'], icon: Users },
  { tab: 'experimental', keywords: ['podgląd', 'preview', 'beta'], icon: FlaskConical },
];

const NO_ITEMS: PaletteItem[] = [];

function useSourceResults(mode: 'search' | 'new-message', input: PaletteSourceInput, off: ReadonlySet<string>) {
  return paletteSources(mode).map((source) => {
    const on = !off.has(paletteSourceModule(source) ?? '');
    const r = source.useItems(on ? input : { ...input, open: false, remote: false, messageQuery: null });
    return on ? r : { items: NO_ITEMS, searching: false };
  });
}

export interface PaletteData {
  items: PaletteItem[];
  searching: boolean;
}

export function usePaletteItems(open: boolean, query: string, extraCommands: PaletteItem[], messageFilters?: ChatSearchQuery | null): PaletteData {
  const { user, org, project, projects, orgs, hasRole, setOrg, setProject, updateSettings } = useSession();
  const [, setTheme] = useTheme();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const registered = useRegisteredPaletteCommands();
  const off = useModulesOff();
  const navItems = useNavItems();

  const words = useMemo(() => freeText(parseChatSearch(query)), [query]);
  const q = useDebounced(words.trim(), 160);
  const filtered = !!messageFilters;
  const remoteOn = open && q.length >= 2 && !filtered;
  const messageKey = useDebounced(JSON.stringify(messageFilters ?? { q }), 160);
  const messageQuery = useMemo(() => JSON.parse(messageKey) as ChatSearchQuery, [messageKey]);
  const messagesOn = open && (filtered ? hasSearchInput(messageQuery) : messageQuery.q.length >= 2);

  const input: PaletteSourceInput = { open, query: q, remote: remoteOn, messageQuery: messagesOn ? messageQuery : null, filtered, pathname };
  const results = useSourceResults('search', input, off);
  const sourceLists = results.map((r) => r.items);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one dependency per source (each memoizes its items; fixed length)
  const sourceItems = useMemo(() => sourceLists.flat(), sourceLists);

  const moduleCommands = useMemo<PaletteCommand[]>(
    () => webModules.filter((m) => !off.has(m.id)).flatMap((m) => [...(m.navItems ?? []).flatMap((n) => n.commands ?? []), ...(m.paletteCommands ?? [])]),
    [off],
  );

  const local = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = sourceItems.filter((i) => i.kind !== 'command');
    for (const n of navItems) out.push({ key: `page:${n.to}`, kind: 'page', label: n.label, group: GROUP.pages, to: n.to, icon: n.icon, ...(n.shortLabel ? { keywords: [n.shortLabel] } : {}) });
    out.push({
      key: 'page:me',
      kind: 'page',
      label: shellMessages.t('nav.myProfile'),
      hint: user.name,
      keywords: ['profil', 'konto', 'ja', 'profile', 'me', user.email],
      group: GROUP.pages,
      to: `/people/${user.id}`,
      icon: CircleUser,
    });
    for (const s of SETTINGS_PAGES)
      out.push({
        key: `page:settings:${s.tab}`,
        kind: 'page',
        label: shellMessages.t(`palette.settings.${s.tab}`),
        keywords: s.keywords,
        group: GROUP.pages,
        to: `/settings?tab=${s.tab}`,
        icon: s.icon,
      });

    const cmd = (c: PaletteCommand): PaletteItem => ({
      key: `cmd:${c.id}`,
      kind: 'command',
      label: c.label,
      group: c.group ?? GROUP.commands,
      ...(c.hint ? { hint: c.hint } : {}),
      ...(c.keywords ? { keywords: c.keywords } : {}),
      ...(c.icon ? { icon: c.icon } : {}),
      ...(c.shortcut ? { shortcut: c.shortcut } : {}),
      ...(c.to ? { to: c.to } : {}),
      ...(c.run ? { run: c.run } : {}),
    });
    out.push(...extraCommands);
    out.push(...sourceItems.filter((i) => i.kind === 'command'));
    out.push(
      cmd({
        id: 'core.support.report',
        label: shellMessages.t('palette.report'),
        hint: shellMessages.t('nav.support'),
        keywords: ['support', 'pomoc', 'help', 'błąd', 'bug', 'zgłoszenie', 'kontakt'],
        icon: LifeBuoy,
        to: '/support?tab=report#zglos-problem',
      }),
    );
    out.push(
      cmd({
        id: 'core.whatsNew',
        label: whatsNewMessages.t('title'),
        hint: whatsNewMessages.t('palette.hint', { version: APP_VERSION }),
        keywords: ['nowości', 'zmiany', 'aktualizacja', 'wersja', 'changelog', 'release notes', 'update', 'version', "what's new"],
        icon: Sparkles,
        to: '/whats-new',
      }),
    );
    out.push(
      cmd({
        id: 'core.shortcuts',
        label: shellMessages.t('shortcuts.title'),
        keywords: ['klawiatura', 'pomoc', 'shortcuts', 'keyboard'],
        icon: Keyboard,
        shortcut: 'mod+/',
        run: () => openShortcutsHelp(),
      }),
    );
    for (const t of THEMES) {
      out.push(
        cmd({
          id: `core.theme.${t.id}`,
          label: shellMessages.t(`palette.theme.${t.id}`),
          keywords: ['motyw', 'wygląd', 'theme'],
          icon: t.icon,
          run: () => {
            setTheme(t.id);
            void updateSettings({ theme: t.id });
          },
        }),
      );
    }
    for (const l of LANGUAGES) {
      out.push(
        cmd({
          id: `core.language.${l}`,
          label: shellMessages.t(`palette.lang.${l}`),
          keywords: ['język', 'language', 'english', 'polski'],
          icon: Languages,
          run: () => void updateSettings({ locale: l }),
        }),
      );
    }
    for (const o of orgs)
      if (o.id !== org.id) out.push(cmd({ id: `core.org.${o.id}`, label: shellMessages.t('palette.switchOrg', { name: o.name }), keywords: ['organizacja'], icon: Users, run: () => setOrg(o.id) }));
    if (project) out.push(cmd({ id: 'core.project.all', label: shellMessages.t('palette.allProjects'), keywords: ['projekt'], icon: FolderKanban, run: () => setProject(null) }));
    for (const p of projects)
      if (p.id !== project?.id)
        out.push(
          cmd({ id: `core.project.${p.id}`, label: shellMessages.t('palette.switchProject', { name: p.name }), keywords: ['projekt', p.slug], icon: FolderKanban, run: () => setProject(p.id) }),
        );
    for (const c of [...moduleCommands, ...registered]) if (!c.minRole || hasRole(c.minRole)) out.push(cmd(c));
    return out;
  }, [sourceItems, navItems, user.id, user.name, user.email, projects, project, orgs, org.id, moduleCommands, registered, extraCommands, hasRole, setOrg, setProject, setTheme, updateSettings]);

  const searching = (remoteOn && q !== words.trim()) || (messagesOn && messageKey !== JSON.stringify(messageFilters ?? { q })) || results.some((r) => r.searching);
  return { items: local, searching };
}

export function useNewMessageItems(open: boolean): PaletteItem[] {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const input: PaletteSourceInput = { open, query: '', remote: false, messageQuery: null, filtered: false, pathname };
  const results = useSourceResults('new-message', input, useModulesOff());
  const lists = results.map((r) => r.items);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one dependency per source (fixed length)
  return useMemo(() => lists.flat(), lists);
}
