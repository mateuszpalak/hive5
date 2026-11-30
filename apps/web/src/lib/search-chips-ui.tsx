import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { AtSign, CalendarDays, CircleDot, Hash, Image, Link2, ListTodo, Lock, MessageCircle, MessagesSquare, Paperclip, X, type LucideIcon } from 'lucide-react';
import { activeOperator, parseChatSearch, type ChatSearchHas, type ChatSearchIs, type ChatSearchToken } from '@hive/contracts';
import { Avatar, cn, type MenuItem } from '@/ui';
import { libMessages } from './messages';
import {
  CHIP_PREFIX,
  absorbOperators,
  addChip,
  applySuggestion,
  chatSearchQuery,
  chipAriaLabel,
  chipKey,
  chipSuggestions,
  chipSyntax,
  chipText,
  resolveToken,
  type ChatSearchQuery,
  type ChipAvatar,
  type ChipContext,
  type ChipSuggestion,
  type SearchChip,
} from './search-chips';

export const HAS_ICON: Record<ChatSearchHas, LucideIcon> = { link: Link2, plik: Paperclip, obraz: Image, wzmianka: AtSign, zadanie: ListTodo };
export const IS_ICON: Record<ChatSearchIs, LucideIcon> = { nieprzeczytane: CircleDot, wątek: MessagesSquare };

function channelIcon(kind: string): LucideIcon {
  return kind === 'private' ? Lock : kind === 'public' ? Hash : MessageCircle;
}

function ChipLead({ chip }: { chip: SearchChip }): ReactNode {
  if (chip.op === 'from') return <Avatar name={chip.avatar.name} src={chip.avatar.src} slug={chip.avatar.slug ?? null} kind={chip.avatar.kind} size="xs" className="-ml-0.5" />;
  if (chip.op === 'in' && chip.avatar) return <Avatar name={chip.avatar.name} src={chip.avatar.src} slug={chip.avatar.slug ?? null} kind={chip.avatar.kind} size="xs" className="-ml-0.5" />;
  const Icon = chip.op === 'in' ? channelIcon(chip.channelKind) : chip.op === 'has' ? HAS_ICON[chip.value] : chip.op === 'is' ? IS_ICON[chip.value] : CalendarDays;
  return <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />;
}

/** One active filter: lead (avatar / icon), "Author" + value, remove button. */
export function SearchChipPill({ chip, onRemove, removeFocusable, className }: { chip: SearchChip; onRemove?: () => void; removeFocusable?: boolean; className?: string }) {
  const t = chipText(chip);
  return (
    <span
      className={cn(
        'inline-flex h-6 max-w-[16rem] shrink-0 items-center gap-1 rounded-md bg-surface-2 pr-0.5 pl-1.5 text-xs ring-1 ring-border/70 ring-inset pointer-coarse:h-7',
        !onRemove && 'pr-1.5',
        className,
      )}
      title={chipSyntax(chip)}
    >
      <ChipLead chip={chip} />
      <span className="text-muted">{t.prefix}</span>
      <span className="truncate font-medium text-fg">{t.value}</span>
      {onRemove && (
        <button
          type="button"
          tabIndex={removeFocusable ? 0 : -1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
          aria-label={libMessages.t('search.removeFilter', { chip: chipAriaLabel(chip) })}
          className="grid size-5 shrink-0 place-items-center rounded text-subtle pointer-coarse:size-6 transition-colors hover:bg-surface-3 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

function SuggestionLead({ s }: { s: ChipSuggestion }) {
  const avatar: ChipAvatar | undefined = s.type === 'chip' ? s.avatar : undefined;
  if (avatar) return <Avatar name={avatar.name} src={avatar.src} slug={avatar.slug ?? null} kind={avatar.kind} size="xs" />;
  if (s.type === 'operator') return <span className="font-mono text-[11px] font-semibold text-subtle">{s.op === 'from' || s.op === 'in' ? s.insert.slice(-1) : ':'}</span>;
  return <ChipLead chip={s.chip} />;
}

/** A row of the operator autocomplete (dialog listbox and ⌘K both use it). */
export function SuggestionContent({ s }: { s: ChipSuggestion }) {
  return (
    <>
      <span className="grid size-6 shrink-0 place-items-center">
        <SuggestionLead s={s} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate', s.type === 'operator' && 'font-mono text-[13px]')}>{s.label}</span>
        {s.hint && <span className="block truncate text-xs text-muted">{s.hint}</span>}
      </span>
    </>
  );
}

/**
 * Items of the "Filters" menu: operators that need a value are typed into the field (the
 * autocomplete takes over), the fixed ones become chips right away.
 */
export function filterMenuItems(actions: { insert: (text: string) => void; add: (chip: SearchChip) => void }): MenuItem[] {
  const { t } = libMessages;
  const has = (value: ChatSearchHas): MenuItem => {
    const Icon = HAS_ICON[value];
    return { label: t(`search.menu.has.${value}`), icon: <Icon className="size-4" />, hint: `has:${value}`, onSelect: () => actions.add({ op: 'has', value }) };
  };
  const is = (value: ChatSearchIs): MenuItem => {
    const Icon = IS_ICON[value];
    return { label: t(`search.menu.is.${value}`), icon: <Icon className="size-4" />, hint: `is:${value}`, onSelect: () => actions.add({ op: 'is', value }) };
  };
  return [
    { type: 'label', label: t('search.menu.who') },
    { label: `${CHIP_PREFIX.from}…`, icon: <AtSign className="size-4" />, hint: 'from:', onSelect: () => actions.insert('from:@') },
    { label: t('search.menu.in'), icon: <Hash className="size-4" />, hint: 'in:', onSelect: () => actions.insert('in:') },
    { type: 'separator' },
    { type: 'label', label: t('search.menu.has') },
    has('link'),
    has('plik'),
    has('obraz'),
    has('wzmianka'),
    has('zadanie'),
    { type: 'separator' },
    { type: 'label', label: t('search.menu.only') },
    is('nieprzeczytane'),
    is('wątek'),
    { type: 'separator' },
    { type: 'label', label: t('search.menu.date') },
    { label: t('search.menu.after'), icon: <CalendarDays className="size-4" />, hint: 'after:', onSelect: () => actions.insert('after:') },
    { label: t('search.menu.before'), icon: <CalendarDays className="size-4" />, hint: 'before:', onSelect: () => actions.insert('before:') },
    { label: t('search.menu.on'), icon: <CalendarDays className="size-4" />, hint: 'on:', onSelect: () => actions.insert('on:') },
  ];
}

export interface SearchChipsState {
  text: string;
  chips: SearchChip[];
  /** operators typed but not recognized (shown as a hint, not sent) */
  unresolved: ChatSearchToken[];
  suggestions: ChipSuggestion[];
  setText: (text: string) => void;
  /** Enter: turn every recognizable operator into a chip */
  commit: () => void;
  pick: (s: ChipSuggestion) => void;
  add: (chip: SearchChip) => void;
  remove: (key: string) => void;
  /** Backspace on an empty field; false when there was no chip */
  removeLast: () => boolean;
  /** type an operator stub (`from:@`) at the end of the text */
  insert: (stub: string) => void;
  clear: () => void;
  query: ChatSearchQuery;
}

/** Text + chips of an operator-aware search field (dialog and ⌘K). */
export function useSearchChips(ctx: ChipContext, initial: { text?: string; chips?: SearchChip[] } = {}): SearchChipsState {
  const [text, setRawText] = useState(initial.text ?? '');
  const [chips, setChips] = useState<SearchChip[]>(initial.chips ?? []);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const setText = useCallback((value: string) => {
    const r = absorbOperators(value, [], ctxRef.current, { keepActive: true });
    if (r.chips.length) setChips((prev) => r.chips.reduce(addChip, prev));
    setRawText(r.chips.length ? r.text : value);
  }, []);
  const commit = useCallback(() => {
    const r = absorbOperators(text, [], ctxRef.current);
    if (!r.chips.length) return;
    setChips((prev) => r.chips.reduce(addChip, prev));
    setRawText(r.text);
  }, [text]);
  const sugg = useMemo(() => chipSuggestions(text, ctx), [text, ctx]);
  const pick = useCallback(
    (s: ChipSuggestion) => {
      if (!sugg) return;
      if (s.type === 'chip') setChips((prev) => addChip(prev, s.chip));
      setRawText(applySuggestion(text, s, sugg));
    },
    [sugg, text],
  );
  const add = useCallback((chip: SearchChip) => setChips((prev) => addChip(prev, chip)), []);
  const remove = useCallback((key: string) => setChips((prev) => prev.filter((c) => chipKey(c) !== key)), []);
  const removeLast = useCallback(() => {
    if (!chips.length) return false;
    setChips((prev) => prev.slice(0, -1));
    return true;
  }, [chips.length]);
  const insert = useCallback((stub: string) => setRawText((t) => (t && !/\s$/.test(t) ? `${t} ${stub}` : `${t}${stub}`)), []);
  const clear = useCallback(() => {
    setChips([]);
    setRawText('');
  }, []);
  const unresolved = useMemo(() => {
    const active = activeOperator(text);
    return parseChatSearch(text).tokens.filter((t) => !(active && t.start === active.start) && !resolveToken(t, ctx));
  }, [text, ctx]);
  const query = useMemo(() => chatSearchQuery(text, chips, ctx.now), [text, chips, ctx.now]);
  return { text, chips, unresolved, suggestions: sugg?.suggestions ?? [], setText, commit, pick, add, remove, removeLast, insert, clear, query };
}
