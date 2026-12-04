import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Command } from 'cmdk';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { ArrowDown, CalendarDays, CheckCheck, CornerDownLeft, Hash, MessageSquarePlus, Search, SlidersHorizontal, X } from 'lucide-react';
import { freeText, parseChatSearch, type Id, type Mention } from '@hive/contracts';
import { api } from '@/lib/api';
import { onOpenCommandPalette, openShortcutsHelp, type PaletteMode } from '@/lib/commands';
import { GROUP, adjacentUnread, channelIdFromPath, groupItems, hasUnread, kindLabel, rankPalette, sidebarOrder, type PaletteItem } from '@/lib/palette';
import { loadRecents, recordRecent, type RecentEntry, type RecentKind } from '@/lib/recents';
import { detectMac, shortcutKeys } from '@/lib/shortcuts';
import { chipAriaLabel, chipKey, type ChipContext, type ChipSuggestion } from '@/lib/search-chips';
import { HAS_ICON, IS_ICON, SearchChipPill, useSearchChips } from '@/lib/search-chips-ui';
import { Avatar, CountBadge, Spinner, cn, toast, usePresence, type PresenceState } from '@/ui';
import { useChatChannels, useChatDirectory, useMarkChannelRead, useNewMessageItems, usePaletteItems } from './palette-data';
import { useSession } from './session';
import { shellMessages } from './messages';

const IS_MAC = detectMac();

export function ShortcutKeys({ keys, className }: { keys: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-0.5', className)}>
      {shortcutKeys(keys, IS_MAC).map((k, i) => (
        <kbd key={i} className="min-w-5 rounded border border-border bg-surface-2 px-1 py-px text-center font-sans text-[11px] leading-4 text-muted">
          {k}
        </kbd>
      ))}
    </span>
  );
}

/** in-app navigation for paths that may carry a query string (`/chat/<id>?message=…`) */
export function useNavigateTo(): (to: string) => void {
  const router = useRouter();
  return useCallback((to: string) => router.history.push(to), [router]);
}

/** Mounted once by the shell; opens on ⌘K / ⇧⌘K (see GlobalShortcuts) or `openCommandPalette()`. */
export function CommandPaletteHost() {
  const [mode, setMode] = useState<PaletteMode | null>(null);
  useEffect(() => onOpenCommandPalette((m) => setMode((cur) => (cur === m ? null : m))), []);
  // the palette stays mounted (inert, in its last mode) while it animates out
  const [lastMode, setLastMode] = useState<PaletteMode>('search');
  if (mode && mode !== lastMode) setLastMode(mode);
  const presence = usePresence(mode !== null);
  if (!presence.mounted) return null;
  return <CommandPalette mode={mode ?? lastMode} state={presence.state} presenceRef={presence.ref} onModeChange={setMode} onClose={() => setMode(null)} />;
}

const RECENT_KIND: Partial<Record<PaletteItem['kind'], RecentKind>> = {
  channel: 'channel',
  dm: 'dm',
  agent: 'agent',
  task: 'task',
  workflow: 'workflow',
  doc: 'doc',
  page: 'page',
};

export function CommandPalette({
  mode,
  state = 'open',
  presenceRef,
  onModeChange,
  onClose,
}: {
  mode: PaletteMode;
  /** the element `usePresence` watches for the exit animation (the palette renders in a portal) */
  presenceRef?: Ref<HTMLDivElement>;
  /** 'closed' while it animates out (inert) */
  state?: PresenceState;
  onModeChange: (m: PaletteMode) => void;
  onClose: () => void;
}) {
  const { org, user } = useSession();
  const navigateTo = useNavigateTo();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [peopleQuery, setPeopleQuery] = useState('');
  const [recents, setRecents] = useState<RecentEntry[]>(() => loadRecents(org.id));
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const markRead = useMarkChannelRead();
  const channels = useChatChannels();
  const directory = useChatDirectory(mode === 'search');
  // search mode: message operators (from:@ala has:link …) become chips in the input
  const chipCtx = useMemo<ChipContext>(() => ({ me: user.id, directory: directory.data, channels: channels.data }), [user.id, directory.data, channels.data]);
  const chips = useSearchChips(chipCtx);
  const query = mode === 'search' ? chips.text : peopleQuery;
  const setQuery = mode === 'search' ? chips.setText : setPeopleQuery;
  const filtered = mode === 'search' && chips.chips.length > 0;

  useEffect(() => setRecents(loadRecents(org.id)), [org.id]);
  const clearChips = chips.clear;
  useEffect(() => {
    setPeopleQuery('');
    clearChips();
    inputRef.current?.focus();
  }, [mode, clearChips]);

  // restore focus to where it was as soon as the palette closes (not after its exit animation);
  // the opener is read on the first render, before the input's autoFocus moves focus
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const open = state === 'open';
  useEffect(() => {
    if (!open) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, [open, opener]);

  const currentChannelId = channelIdFromPath(pathname);
  const contextCommands = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [
      {
        key: 'cmd:core.new-message',
        kind: 'command',
        label: shellMessages.t('palette.newMessage'),
        keywords: ['napisz', 'dm', 'rozmowa', 'new message', 'write'],
        group: GROUP.commands,
        icon: MessageSquarePlus,
        shortcut: 'mod+shift+k',
        run: () => (onModeChange('new-message'), 'keep-open'),
      },
    ];
    const list = sidebarOrder(channels.data ?? []);
    const current = list.find((c) => c.id === currentChannelId);
    if (current && hasUnread(current)) {
      out.push({
        key: 'cmd:core.mark-read',
        kind: 'command',
        label: shellMessages.t('palette.markRead'),
        keywords: ['przeczytane', 'mark read'],
        group: GROUP.commands,
        icon: CheckCheck,
        shortcut: 'escape',
        run: () => void markRead(current.id),
      });
    }
    const next = adjacentUnread(list, currentChannelId, 1);
    if (next) {
      out.push({
        key: 'cmd:core.next-unread',
        kind: 'command',
        label: shellMessages.t('palette.nextUnread'),
        keywords: ['nieprzeczytane', 'unread'],
        group: GROUP.commands,
        icon: ArrowDown,
        shortcut: 'alt+arrowdown',
        to: `/chat/${next.id}`,
      });
    }
    return out;
  }, [channels.data, currentChannelId, markRead, onModeChange]);

  const search = usePaletteItems(mode === 'search', query, contextCommands, filtered ? chips.query : null);
  const pickChip = chips.pick;
  const filterItems = useMemo<PaletteItem[]>(() => (mode === 'search' ? chips.suggestions.map((sg) => suggestionItem(sg, () => pickChip(sg))) : []), [mode, chips.suggestions, pickChip]);

  const openDm = useCallback(
    async (member: Mention, label: string) => {
      setBusy(true);
      try {
        const { channel } = await api.post<{ channel: { id: Id } }>('/api/chat/dms', { members: [member] });
        recordRecent(org.id, { to: `/chat/${channel.id}`, label, kind: 'dm' });
        onClose();
        navigateTo(`/chat/${channel.id}`);
      } catch (err) {
        toast.error(shellMessages.t('palette.openFailed'), { description: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(false);
      }
    },
    [org.id, onClose, navigateTo],
  );
  const people = useNewMessageItems(mode === 'new-message', openDm);

  const groups = useMemo(() => {
    if (mode === 'search') {
      const filters = filterItems.length ? [{ heading: shellMessages.t('palette.filters'), items: filterItems }] : [];
      // typing an operator value (from:@al): its suggestions first; a bare word that could start one: last
      const filtersFirst = chips.suggestions[0]?.type === 'chip';
      const ranked = filtered
        ? [{ heading: `${GROUP.messages} · ${chips.chips.map(chipAriaLabel).join(', ')}`, items: search.items.filter((i) => i.kind === 'message') }].filter((g) => g.items.length)
        : rankPalette(freeText(parseChatSearch(query)), search.items, recents);
      return filtersFirst ? [...filters, ...ranked] : [...ranked, ...filters];
    }
    return query.trim() ? rankPalette(query, people, [], { perGroup: 50 }) : groupItems(people);
  }, [mode, query, search.items, people, recents, filterItems, filtered, chips.suggestions, chips.chips]);

  const select = async (item: PaletteItem) => {
    if (busy) return;
    const ctx = {
      navigate: (to: string) => {
        onClose();
        navigateTo(to);
      },
      close: onClose,
    };
    if (item.run) {
      try {
        const result = await item.run(ctx);
        if (result !== 'keep-open' && item.kind === 'command') onClose();
      } catch (err) {
        toast.error(shellMessages.t('palette.runFailed'), { description: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (!item.to) return;
    const kind = RECENT_KIND[item.kind];
    if (kind) recordRecent(org.id, { to: item.to, label: item.label, kind, ...(item.hint ? { hint: item.hint } : {}) });
    ctx.navigate(item.to);
  };

  const searching = mode === 'search' && search.searching;
  const { t } = shellMessages;
  const placeholder = mode === 'search' ? (filtered ? t('palette.searchMessages') : t('palette.searchAll')) : t('palette.whoTo');

  return createPortal(
    <div ref={presenceRef} className="fixed inset-0 z-[60] flex items-start justify-center p-0 sm:px-4 sm:pt-[12vh]">
      <div data-state={state} className="absolute inset-0 motion-fade bg-black/50 backdrop-blur-[2px]" onClick={open ? onClose : undefined} aria-hidden />
      <div
        role="dialog"
        data-state={state}
        inert={!open}
        aria-modal="true"
        aria-label={mode === 'search' ? t('palette.quickSwitcher') : t('palette.newMessage')}
        className="relative flex h-dvh w-full motion-sheet flex-col overflow-hidden border-border bg-surface shadow-pop sm:h-auto sm:max-h-[70vh] sm:max-w-xl sm:rounded-2xl sm:border sm:motion-pop"
      >
        <Command
          label={t('palette.quickSwitcher')}
          shouldFilter={false}
          loop
          className="flex min-h-0 flex-1 flex-col"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (mode === 'new-message' && !query) onModeChange('search');
              else onClose();
            } else if (e.key === 'Backspace' && !query && mode === 'new-message') {
              e.preventDefault();
              onModeChange('search');
            } else if (e.key === 'Backspace' && !query && mode === 'search' && chips.chips.length) {
              e.preventDefault();
              chips.removeLast();
            }
          }}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 safe-area-pad">
            {searching || busy ? <Spinner className="size-4 shrink-0" /> : <Search className="size-4 shrink-0 text-muted" />}
            {mode === 'new-message' && <span className="shrink-0 rounded-md bg-accent/15 px-1.5 py-0.5 text-xs font-medium text-accent">{t('palette.newMessage')}</span>}
            {filtered && (
              <span className="flex max-w-[60%] shrink-0 items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none]" aria-label={t('palette.activeFilters')}>
                {chips.chips.map((c) => (
                  <SearchChipPill
                    key={chipKey(c)}
                    chip={c}
                    onRemove={() => {
                      chips.remove(chipKey(c));
                      inputRef.current?.focus();
                    }}
                  />
                ))}
              </span>
            )}
            <Command.Input
              ref={inputRef}
              value={query}
              onValueChange={setQuery}
              placeholder={placeholder}
              autoFocus
              className="h-control-field min-w-0 flex-1 bg-transparent text-[15px] text-fg placeholder:text-subtle focus:outline-none"
            />
            <button type="button" onClick={onClose} aria-label={t('close')} className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 sm:hidden">
              <X className="size-4" />
            </button>
          </div>
          <Command.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 scrollbar-thin sm:max-h-[calc(70vh-6.5rem)]">
            <Command.Empty className="px-3 py-8 text-center text-sm text-muted">
              {searching
                ? t('palette.searching')
                : mode === 'search'
                  ? filtered
                    ? t('palette.noFiltered')
                    : query.trim()
                      ? t('palette.noResults', { query: query.trim() })
                      : t('palette.startTyping')
                  : t('palette.noPerson')}
            </Command.Empty>
            {groups.map((g) => (
              <Command.Group
                key={g.heading}
                heading={g.heading}
                className="mb-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle"
              >
                {g.items.map((item) => (
                  <PaletteRow key={`${g.heading}:${item.key}`} item={item} value={`${g.heading}:${item.key}`} showKind={g.heading === GROUP.recent} onSelect={() => void select(item)} />
                ))}
              </Command.Group>
            ))}
          </Command.List>
          <footer className="hidden items-center gap-4 border-t border-border px-3 py-2 text-xs text-subtle sm:flex">
            <span className="inline-flex items-center gap-1">
              <ShortcutKeys keys="arrowup" />
              <ShortcutKeys keys="arrowdown" /> {t('palette.pick')}
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="size-3.5" /> {t('palette.open')}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutKeys keys="escape" /> {mode === 'new-message' ? t('palette.back') : t('palette.close')}
            </span>
            <button type="button" className="ml-auto inline-flex items-center gap-1 hover:text-fg" onClick={() => (onClose(), openShortcutsHelp())}>
              <ShortcutKeys keys="mod+/" /> {t('palette.shortcuts')}
            </button>
          </footer>
        </Command>
      </div>
    </div>,
    document.body,
  );
}

function PaletteRow({ item, value, showKind, onSelect }: { item: PaletteItem; value: string; showKind: boolean; onSelect: () => void }) {
  const Icon = item.icon;
  return (
    <Command.Item value={value} onSelect={onSelect} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-fg select-none data-[selected=true]:bg-surface-2 sm:py-1.5">
      <span className="grid size-6 shrink-0 place-items-center text-muted [&>svg]:size-4">
        {item.avatar ? <Avatar name={item.avatar.name} src={item.avatar.src} kind={item.avatar.kind} size="xs" /> : Icon ? <Icon /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate', (item.unread ?? 0) > 0 && 'font-semibold')}>{item.label}</span>
        {item.hint && <span className="block truncate text-xs text-muted">{item.hint}</span>}
      </span>
      {showKind && <span className="shrink-0 text-xs text-subtle">{kindLabel(item.kind)}</span>}
      {(item.unread ?? 0) > 0 && <CountBadge count={item.unread ?? 0} />}
      {item.shortcut && <ShortcutKeys keys={item.shortcut} className="hidden sm:inline-flex" />}
    </Command.Item>
  );
}

/** An operator autocomplete entry as a palette row (picking it keeps the palette open). */
function suggestionItem(sg: ChipSuggestion, pick: () => void): PaletteItem {
  const base = { key: `filter:${sg.key}`, kind: 'command' as const, label: sg.label, group: shellMessages.t('palette.filters'), run: () => (pick(), 'keep-open' as const) };
  if (sg.type === 'operator') return { ...base, hint: sg.hint, icon: SlidersHorizontal };
  const c = sg.chip;
  const avatar = sg.avatar ? { avatar: { name: sg.avatar.name, src: sg.avatar.src, kind: sg.avatar.kind } } : {};
  const icon = c.op === 'has' ? HAS_ICON[c.value] : c.op === 'is' ? IS_ICON[c.value] : c.op === 'in' ? Hash : CalendarDays;
  return { ...base, ...(sg.hint ? { hint: sg.hint } : {}), ...avatar, icon };
}
