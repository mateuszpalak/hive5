import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Command } from 'cmdk';
import { useRouter } from '@tanstack/react-router';
import { CalendarDays, Hash, MessageSquarePlus, Search, SlidersHorizontal, X } from 'lucide-react';
import { freeText, parseChatSearch } from '@hive/contracts';
import { onOpenCommandPalette, openShortcutsHelp, type PaletteMode } from '@/lib/commands';
import { GROUP, groupItems, kindLabel, rankPalette, type PaletteItem } from '@/lib/palette';
import { loadRecents, recordRecent, type RecentEntry, type RecentKind } from '@/lib/recents';
import { detectMac, shortcutKeys } from '@/lib/shortcuts';
import { chipAriaLabel, chipKey, type ChipContext, type ChipSuggestion } from '@/lib/search-chips';
import { HAS_ICON, IS_ICON, SearchChipPill, useSearchChips } from '@/lib/search-chips-ui';
import { Avatar, Spinner, cn, toast, usePresence, type PresenceState } from '@/ui';
import { useChatChannels, useChatDirectory } from './module-provided';
import { useNewMessageItems, usePaletteItems } from './palette-data';
import { useSession } from './session';
import { shellMessages } from './messages';

const IS_MAC = detectMac();

export function ShortcutKeys({ keys, className }: { keys: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-0.5', className)}>
      {shortcutKeys(keys, IS_MAC).map((k, i) => (
        <kbd key={i} className="min-w-5 rounded-xs border border-line-strong px-1 py-px text-center font-mono text-[10.5px] leading-4 font-medium text-muted">
          {k}
        </kbd>
      ))}
    </span>
  );
}

export function useNavigateTo(): (to: string) => void {
  const router = useRouter();
  return useCallback((to: string) => router.history.push(to), [router]);
}

export function CommandPaletteHost() {
  const [mode, setMode] = useState<PaletteMode | null>(null);
  useEffect(() => onOpenCommandPalette((m) => setMode((cur) => (cur === m ? null : m))), []);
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
  presenceRef?: Ref<HTMLDivElement>;
  state?: PresenceState;
  onModeChange: (m: PaletteMode) => void;
  onClose: () => void;
}) {
  const { org, user } = useSession();
  const navigateTo = useNavigateTo();
  const [peopleQuery, setPeopleQuery] = useState('');
  const [recents, setRecents] = useState<RecentEntry[]>(() => loadRecents(org.id));
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const channels = useChatChannels();
  const directory = useChatDirectory(mode === 'search');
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

  const contextCommands = useMemo<PaletteItem[]>(
    () => [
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
    ],
    [onModeChange],
  );

  const search = usePaletteItems(mode === 'search', query, contextCommands, filtered ? chips.query : null);
  const pickChip = chips.pick;
  const filterItems = useMemo<PaletteItem[]>(() => (mode === 'search' ? chips.suggestions.map((sg) => suggestionItem(sg, () => pickChip(sg))) : []), [mode, chips.suggestions, pickChip]);

  const people = useNewMessageItems(mode === 'new-message');

  const groups = useMemo(() => {
    if (mode === 'search') {
      const filters = filterItems.length ? [{ heading: shellMessages.t('palette.filters'), items: filterItems }] : [];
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
        const pending = item.run(ctx);
        if (pending instanceof Promise) setBusy(true);
        const result = await pending;
        if (result !== 'keep-open' && item.kind === 'command') onClose();
      } catch (err) {
        toast.error(shellMessages.t('palette.runFailed'), { description: err instanceof Error ? err.message : String(err) });
      } finally {
        setBusy(false);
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
      <div data-state={state} className="absolute inset-0 motion-fade bg-scrim" onClick={open ? onClose : undefined} aria-hidden />
      <div
        role="dialog"
        data-state={state}
        inert={!open}
        aria-modal="true"
        aria-label={mode === 'search' ? t('palette.quickSwitcher') : t('palette.newMessage')}
        className="relative flex h-dvh w-full motion-sheet flex-col overflow-hidden border-line-strong bg-bg text-ink shadow-dialog sm:h-auto sm:max-h-[70vh] sm:max-w-[600px] sm:rounded-2xl sm:border sm:motion-pop"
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
          <div className="flex min-h-14 items-center gap-2.5 border-b border-line pr-3 pl-4 safe-area-pad sm:min-h-[52px] sm:px-4">
            {searching || busy ? <Spinner className="size-4 shrink-0" /> : <Search className="size-4 shrink-0 text-muted" />}
            {mode === 'new-message' && <span className="shrink-0 rounded-xs border border-line-strong px-1.5 py-0.5 text-xs font-medium text-muted">{t('palette.newMessage')}</span>}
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
              className="h-control-field min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-subtle focus:outline-none sm:text-[15px]"
            />
            <button type="button" onClick={onClose} aria-label={t('close')} className="grid size-touch shrink-0 place-items-center rounded-sm text-muted hover:bg-selected sm:hidden">
              <X className="size-5" />
            </button>
          </div>
          <Command.List className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1.5 scrollbar-thin sm:max-h-[calc(70vh-6.5rem)] sm:px-1.5 sm:py-1">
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
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle"
              >
                {g.items.map((item) => (
                  <PaletteRow key={`${g.heading}:${item.key}`} item={item} value={`${g.heading}:${item.key}`} onSelect={() => void select(item)} />
                ))}
              </Command.Group>
            ))}
          </Command.List>
          <footer className="hidden h-[34px] shrink-0 items-center gap-3.5 border-t border-line bg-panel px-3.5 text-[11px] text-subtle sm:flex">
            <span className="inline-flex items-center gap-1">
              <ShortcutKeys keys="arrowup" />
              <ShortcutKeys keys="arrowdown" /> {t('palette.pick')}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutKeys keys="enter" /> {t('palette.open')}
            </span>
            <span className="inline-flex items-center gap-1">
              <ShortcutKeys keys="escape" /> {mode === 'new-message' ? t('palette.back') : t('palette.close')}
            </span>
            <button type="button" className="ml-auto inline-flex items-center gap-1 hover:text-ink" onClick={() => (onClose(), openShortcutsHelp())}>
              <ShortcutKeys keys="mod+/" /> {t('palette.shortcuts')}
            </button>
          </footer>
        </Command>
      </div>
    </div>,
    document.body,
  );
}

function PaletteRow({ item, value, onSelect }: { item: PaletteItem; value: string; onSelect: () => void }) {
  const Icon = item.icon;
  const unread = item.unread ?? 0;
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm text-ink select-none data-[selected=true]:bg-selected',
        item.hint ? 'min-h-14 py-1.5 sm:min-h-11' : 'min-h-12 sm:min-h-[34px]',
      )}
    >
      {item.avatar ? (
        <Avatar name={item.avatar.name} src={item.avatar.src} kind={item.avatar.kind} size="xs" className="size-6" />
      ) : (
        <span className="grid size-6 shrink-0 place-items-center rounded-sm bg-raised text-muted [&>svg]:size-3.5" aria-hidden>
          {Icon ? <Icon /> : null}
        </span>
      )}
      <span className="min-w-0 flex-1 leading-tight">
        <span className={cn('block truncate', unread > 0 && 'font-semibold')}>{item.label}</span>
        {item.hint && <span className="mt-0.5 block truncate text-xs text-muted">{item.hint}</span>}
      </span>
      {unread > 0 && <span className="shrink-0 font-mono text-[11px] text-on-waiting tabular-nums">{unread > 99 ? '99+' : unread}</span>}
      <span className="hidden shrink-0 text-[11px] text-subtle sm:inline">{kindLabel(item.kind)}</span>
      {item.shortcut && <ShortcutKeys keys={item.shortcut} className="hidden sm:inline-flex" />}
    </Command.Item>
  );
}

function suggestionItem(sg: ChipSuggestion, pick: () => void): PaletteItem {
  const base = { key: `filter:${sg.key}`, kind: 'command' as const, label: sg.label, group: shellMessages.t('palette.filters'), run: () => (pick(), 'keep-open' as const) };
  if (sg.type === 'operator') return { ...base, hint: sg.hint, icon: SlidersHorizontal };
  const c = sg.chip;
  const avatar = sg.avatar ? { avatar: { name: sg.avatar.name, src: sg.avatar.src, kind: sg.avatar.kind } } : {};
  const icon = c.op === 'has' ? HAS_ICON[c.value] : c.op === 'is' ? IS_ICON[c.value] : c.op === 'in' ? Hash : CalendarDays;
  return { ...base, ...(sg.hint ? { hint: sg.hint } : {}), ...avatar, icon };
}
