import { chatChannelsResponseSchema } from '@hive/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  CircleUser,
  FileText,
  FlaskConical,
  FolderKanban,
  Hash,
  KanbanSquare,
  Keyboard,
  Languages,
  LifeBuoy,
  Lock,
  MessageSquare,
  MessageSquareText,
  Monitor,
  Moon,
  Palette,
  Sparkles,
  Sun,
  User as UserIcon,
  Users,
  Workflow,
} from 'lucide-react';
import { freeText, parseChatSearch, type Id, type KnowledgeSearchHit, type Mention, type Task, type WorkflowDefinition } from '@hive/contracts';
import type { PaletteCommand } from '@/module-api';
import { api } from '@/lib/api';
import { toast } from '@/ui';
import { useRegisteredPaletteCommands, openShortcutsHelp } from '@/lib/commands';
import { GROUP, isDirectKind, type PaletteItem, type UnreadChannelLike } from '@/lib/palette';
import type { ThemePreference } from '@hive/contracts';
import { useTheme } from '@/lib/theme';
import { markdownToPlain } from '@/lib/plain-text';
import { hasSearchInput, type ChatSearchQuery } from '@/lib/search-chips';
import { webModules } from './modules';
import { useSession } from './session';
import { allNavItems } from './TopNav';
import { type LocalePreference } from '@/lib/i18n';
import { shellMessages } from './messages';
import { whatsNewMessages } from './whats-new/messages';
import { APP_VERSION } from './whats-new/version';

/**
 * Data behind the ⌘K palette. Chat data is read through the chat module's query keys
 * (`['chat','channels',org]`, `['chat','directory',org]`) with the same response shape, so the
 * palette shares the cache (and live unread counts) with the sidebar instead of fetching twice.
 */

// --- local shims of the chat module's types (modules can't be imported by the shell) ----------

export interface PaletteChannel extends UnreadChannelLike {
  isMember?: boolean;
  members?: Mention[];
  topic?: string;
}

export interface PaletteDirectory {
  users: { id: Id; name: string; email: string; avatarUrl: string | null }[];
  agents: { id: Id; slug: string; name: string; avatar: string | null; role: string; status: string }[];
}

interface MessageHit {
  message: { id: Id; channelId: Id; threadId: Id | null; body: string; conversationId?: Id | null };
  channel: { id: Id; name: string; kind: string };
  snippet: string;
}

export const chatChannelsKey = (orgId: Id) => ['chat', 'channels', orgId] as const;
export const chatDirectoryKey = (orgId: Id) => ['chat', 'directory', orgId] as const;

export function useChatChannels(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: chatChannelsKey(org.id),
    queryFn: () => api.get('/api/chat/channels', chatChannelsResponseSchema).then((r) => r.channels),
    staleTime: 30_000,
    enabled,
  });
}

export function useChatDirectory(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: chatDirectoryKey(org.id),
    queryFn: () => api.get<PaletteDirectory>('/api/chat/directory'),
    staleTime: 60_000,
    enabled,
  });
}

/**
 * Mark a conversation as read (Esc, palette command): POST …/read, then clear its counters in the
 * shared chat cache right away (the server also sends `chat.unread.changed`).
 */
export function useMarkChannelRead(): (channelId: Id) => Promise<void> {
  const qc = useQueryClient();
  const { org } = useSession();
  return useCallback(
    async (channelId: Id) => {
      const key = chatChannelsKey(org.id);
      const before = qc.getQueryData<PaletteChannel[]>(key);
      qc.setQueryData<PaletteChannel[]>(key, (prev) => prev?.map((c) => (c.id === channelId ? { ...c, unread: 0, mentions: 0 } : c)));
      try {
        // DMs with tabs (PLQ-407): the badge counts every tab, so all of them are marked read
        await api.post(`/api/chat/channels/${channelId}/read`, { allTabs: true });
      } catch (err) {
        if (before) qc.setQueryData(key, before);
        toast.error(shellMessages.t('palette.markReadFailed'), { description: err instanceof Error ? err.message : String(err) });
      }
    },
    [qc, org.id],
  );
}

export function dmTitle(c: PaletteChannel, me: Id, dir: PaletteDirectory | undefined): string {
  if (!isDirectKind(c.kind)) return c.name;
  const others = (c.members ?? []).filter((m) => !(m.kind === 'user' && m.id === me));
  const { t } = shellMessages;
  if (!others.length) return t('you');
  return others.map((m) => (m.kind === 'user' ? (dir?.users.find((u) => u.id === m.id)?.name ?? t('unknownUser')) : (dir?.agents.find((a) => a.id === m.id)?.name ?? t('agent')))).join(', ');
}

export function taskKeyPrefix(projectSlug: string): string {
  return (
    projectSlug
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(0, 4) || 'TASK'
  );
}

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

/** Settings tabs reachable from the palette (core tabs; module tabs come from settingsPanels). */
export const SETTINGS_PAGES: { tab: 'profile' | 'appearance' | 'notifications' | 'projects' | 'org' | 'experimental'; keywords: string[]; icon: typeof Sun }[] = [
  { tab: 'profile', keywords: ['konto', 'motyw', 'wygląd', 'account', 'profile'], icon: UserIcon },
  { tab: 'appearance', keywords: ['motyw', 'dymki', 'tapeta', 'rozmiar tekstu', 'gęstość', 'czat', 'język', 'theme', 'language', 'appearance'], icon: Palette },
  { tab: 'notifications', keywords: ['dźwięk', 'wyciszenie', 'alerty', 'notifications', 'sound'], icon: Bell },
  { tab: 'projects', keywords: ['repozytorium', 'github', 'repository', 'projects'], icon: FolderKanban },
  { tab: 'org', keywords: ['członkowie', 'role', 'zespół', 'members', 'team'], icon: Users },
  { tab: 'experimental', keywords: ['podgląd', 'preview', 'beta'], icon: FlaskConical },
];

export interface PaletteData {
  items: PaletteItem[];
  /** remote searches still running for the current query */
  searching: boolean;
}

/**
 * Every item of the palette in `search` mode. Local sources (channels, DMs, agents, people,
 * workflows, pages, commands) are always present; tasks, knowledge documents and messages come
 * from the server search endpoints for queries of 2+ characters.
 */
export function usePaletteItems(open: boolean, query: string, extraCommands: PaletteItem[], messageFilters?: ChatSearchQuery | null): PaletteData {
  const { user, org, project, projects, orgs, hasRole, setOrg, setProject, updateSettings } = useSession();
  const [, setTheme] = useTheme();
  const channels = useChatChannels(open);
  const directory = useChatDirectory(open);
  const workflows = useQuery({
    queryKey: ['palette', 'workflows', org.id],
    queryFn: () => api.get<{ workflows: WorkflowDefinition[] }>('/api/workflows').then((r) => r.workflows),
    staleTime: 60_000,
    enabled: open,
  });
  const registered = useRegisteredPaletteCommands();

  // operators (`from:@ala has:link`) only narrow the message results; the rest searches the words
  const words = useMemo(() => freeText(parseChatSearch(query)), [query]);
  const q = useDebounced(words.trim(), 160);
  const filtered = !!messageFilters;
  const remoteOn = open && q.length >= 2 && !filtered;
  const messageKey = useDebounced(JSON.stringify(messageFilters ?? { q }), 160);
  const messageQuery = useMemo(() => JSON.parse(messageKey) as ChatSearchQuery, [messageKey]);
  const messagesOn = open && (filtered ? hasSearchInput(messageQuery) : messageQuery.q.length >= 2);
  const searchProjects = useMemo(() => (project ? [project] : projects.slice(0, 8)), [project, projects]);

  const tasks = useQuery({
    queryKey: ['palette', 'tasks', org.id, searchProjects.map((p) => p.id).join(','), q],
    queryFn: async () => {
      const lists = await Promise.all(
        searchProjects.map((p) =>
          api
            .get<{ tasks: Task[] }>(`/api/tasks/projects/${p.id}/tasks`, { query: { q, limit: 5 } })
            .then((r) => r.tasks.map((t) => ({ task: t, prefix: taskKeyPrefix(p.slug), projectName: p.name })))
            .catch(() => []),
        ),
      );
      return lists.flat();
    },
    enabled: remoteOn && searchProjects.length > 0,
    staleTime: 15_000,
  });
  const docs = useQuery({
    queryKey: ['palette', 'docs', org.id, q],
    queryFn: () => api.get<{ hits: KnowledgeSearchHit[] }>('/api/knowledge/search', { query: { q, limit: 6 } }).then((r) => r.hits),
    enabled: remoteOn,
    staleTime: 15_000,
  });
  const messages = useQuery({
    queryKey: ['palette', 'messages', org.id, messageKey],
    queryFn: () => api.get<{ results: MessageHit[] }>('/api/chat/search', { query: { ...messageQuery, limit: filtered ? 12 : 5 } }).then((r) => r.results),
    enabled: messagesOn,
    staleTime: 15_000,
  });

  const moduleCommands = useMemo<PaletteCommand[]>(() => webModules.flatMap((m) => [...(m.navItems ?? []).flatMap((n) => n.commands ?? []), ...(m.paletteCommands ?? [])]), []);

  const local = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    const dir = directory.data;
    for (const c of channels.data ?? []) {
      if (c.archivedAt) continue;
      const direct = isDirectKind(c.kind);
      const unread = direct ? Math.max(c.unread, c.mentions) : c.mentions || c.unread;
      if (direct) {
        out.push({ key: `dm:${c.id}`, kind: 'dm', label: dmTitle(c, user.id, dir), group: GROUP.dms, to: `/chat/${c.id}`, icon: c.kind === 'group_dm' ? Users : MessageSquare, unread });
      } else {
        out.push({
          key: `channel:${c.id}`,
          kind: 'channel',
          label: c.name,
          hint: projects.find((p) => p.id === c.projectId)?.name,
          keywords: c.topic ? [c.topic] : [],
          group: GROUP.channels,
          to: `/chat/${c.id}`,
          icon: c.kind === 'private' ? Lock : Hash,
          unread,
        });
      }
    }
    for (const a of dir?.agents ?? []) {
      out.push({
        key: `agent:${a.id}`,
        kind: 'agent',
        label: a.name,
        hint: a.role || undefined,
        keywords: [a.slug, 'agent'],
        group: GROUP.agents,
        to: `/agents/${a.id}`,
        avatar: { name: a.name, src: a.avatar, kind: 'agent' },
      });
    }
    for (const w of workflows.data ?? []) {
      out.push({ key: `workflow:${w.id}`, kind: 'workflow', label: w.name, hint: w.description || undefined, keywords: [w.slug], group: GROUP.workflows, to: `/workflows/${w.id}`, icon: Workflow });
    }
    for (const n of allNavItems) out.push({ key: `page:${n.to}`, kind: 'page', label: n.label, group: GROUP.pages, to: n.to, icon: n.icon, ...(n.shortLabel ? { keywords: [n.shortLabel] } : {}) });
    // PLQ-467: my own profile page (the one others see, with "Edit profile")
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

    // commands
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
    // PLQ-466: the Support page's report, found by what people type when something breaks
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
    // D77: the release notes of this version and the ones before it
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
  }, [
    channels.data,
    directory.data,
    workflows.data,
    user.id,
    user.name,
    user.email,
    projects,
    project,
    orgs,
    org.id,
    moduleCommands,
    registered,
    extraCommands,
    hasRole,
    setOrg,
    setProject,
    setTheme,
    updateSettings,
  ]);

  const remote = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];
    if (!remoteOn && !messagesOn) return out;
    for (const { task, prefix, projectName } of remoteOn ? (tasks.data ?? []) : []) {
      const key = `${prefix}-${task.number}`;
      out.push({
        key: `task:${task.id}`,
        kind: 'task',
        label: task.title,
        hint: `${key} · ${projectName}`,
        keywords: [key, `#${task.number}`],
        group: GROUP.tasks,
        to: `/tasks/${task.id}`,
        icon: KanbanSquare,
        serverRanked: true,
      });
    }
    for (const h of remoteOn ? (docs.data ?? []) : []) {
      out.push({
        key: `doc:${h.doc.id}`,
        kind: 'doc',
        label: h.doc.title,
        hint: stripMarks(h.snippet).slice(0, 80) || undefined,
        keywords: h.doc.tags,
        group: GROUP.docs,
        to: `/knowledge/doc/${h.doc.id}`,
        icon: FileText,
        serverRanked: true,
      });
    }
    const dir = directory.data;
    for (const h of messagesOn ? (messages.data ?? []) : []) {
      const channel = channels.data?.find((c) => c.id === h.channel.id);
      const where = channel ? (isDirectKind(channel.kind) ? dmTitle(channel, user.id, dir) : `#${channel.name}`) : h.channel.name ? `#${h.channel.name}` : 'rozmowa';
      const search = new URLSearchParams({
        message: h.message.id,
        ...(h.message.threadId ? { thread: h.message.threadId } : {}),
        ...(h.message.conversationId ? { c: h.message.conversationId } : {}),
      });
      out.push({
        key: `msg:${h.message.id}`,
        kind: 'message',
        label: stripMarks(h.snippet) || markdownToPlain(h.message.body).slice(0, 80),
        hint: where,
        group: GROUP.messages,
        to: `/chat/${h.channel.id}?${search.toString()}`,
        icon: MessageSquareText,
        serverRanked: true,
      });
    }
    return out;
  }, [remoteOn, messagesOn, tasks.data, docs.data, messages.data, channels.data, directory.data, user.id]);

  const searching = (remoteOn && (q !== words.trim() || tasks.isFetching || docs.isFetching)) || (messagesOn && (messageKey !== JSON.stringify(messageFilters ?? { q }) || messages.isFetching));
  return { items: useMemo(() => [...local, ...remote], [local, remote]), searching };
}

/** ts_headline snippets come with <mark>…</mark> and raw markdown / mention markup; the palette shows plain text. */
export function stripMarks(snippet: string): string {
  return markdownToPlain(snippet);
}

/** People and agents to start a conversation with (⇧⌘K). */
export function useNewMessageItems(open: boolean, onPick: (member: Mention, label: string) => void | Promise<void>): PaletteItem[] {
  const { user } = useSession();
  const directory = useChatDirectory(open);
  return useMemo(() => {
    const out: PaletteItem[] = [];
    for (const u of directory.data?.users ?? []) {
      if (u.id === user.id) continue;
      out.push({
        key: `person:${u.id}`,
        kind: 'person',
        label: u.name,
        hint: u.email,
        keywords: [u.email],
        group: GROUP.people,
        avatar: { name: u.name, src: u.avatarUrl, kind: 'user' },
        run: () => onPick({ kind: 'user', id: u.id }, u.name),
      });
    }
    for (const a of directory.data?.agents ?? []) {
      out.push({
        key: `person-agent:${a.id}`,
        kind: 'agent',
        label: a.name,
        hint: a.role || shellMessages.t('agent'),
        keywords: [a.slug, 'agent'],
        group: GROUP.agents,
        avatar: { name: a.name, src: a.avatar, kind: 'agent' },
        run: () => onPick({ kind: 'agent', id: a.id }, a.name),
      });
    }
    return out;
  }, [directory.data, user.id, onPick]);
}
