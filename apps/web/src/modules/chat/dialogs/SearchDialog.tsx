import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Hash, Lock, MessageCircle, Search, SlidersHorizontal, X } from 'lucide-react';
import type { Actor, Id } from '@hive/contracts';
import {
  useSession,
  markdownToPlain,
  chipAriaLabel,
  chipKey,
  hasSearchInput,
  OPERATOR_HELP,
  type ChipContext,
  type SearchChip,
  filterMenuItems,
  SearchChipPill,
  SuggestionContent,
  useSearchChips,
} from '@/shell';
import { Avatar, Button, cn, Dialog, EmptyState, Menu, Spinner, Switch } from '@/ui';
import { FileIcon } from '../attachments/FileIcon';
import { formatBytes } from '../attachments/files';
import { chatApi, chatKeys } from '../api';
import { dayLabel, snippetParts, timeLabel } from '../format';
import { useChannels, useDirectory, useLookup } from '../hooks';
import type { Directory } from '../types';
import { chatDialogMessages } from './messages';

const { t: tr } = chatDialogMessages;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function resultsLabel(n: number): string {
  return tr('search.results', { count: n });
}

/**
 * Full-text search over all readable conversations. Operators (`from:@ala in:#dev has:link
 * after:7d "fraza" -bez`) turn into removable chips with autocomplete; the "Filters" menu adds them
 * without knowing the syntax.
 */
export function SearchDialog({ open, onClose, channelId, channelLabel }: { open: boolean; onClose: () => void; channelId?: Id; channelLabel?: string }) {
  const { org, user } = useSession();
  const navigate = useNavigate();
  const lookup = useLookup();
  const directory = useDirectory();
  const channels = useChannels();
  const ctx = useMemo<ChipContext>(() => ({ me: user.id, directory: directory.data, channels: channels.data }), [user.id, directory.data, channels.data]);
  const s = useSearchChips(ctx);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);

  const showSuggestions = focused && !dismissed && s.suggestions.length > 0;
  const operatorTyping = s.suggestions[0]?.type === 'chip';
  useEffect(() => {
    setActive(operatorTyping ? 0 : -1);
    setDismissed(false);
  }, [s.text, operatorTyping]);

  // Esc closes the autocomplete first (the dialog listens in the capture phase on document)
  const showRef = useRef(showSuggestions);
  showRef.current = showSuggestions;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showRef.current && e.target === inputRef.current) {
        e.stopPropagation();
        setDismissed(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const here = channels.data?.find((c) => c.id === channelId);
  const hereChip: SearchChip | null = channelId ? { op: 'in', channelId, label: channelLabel ?? tr('search.thisConversationChip'), channelKind: here?.kind ?? 'public' } : null;
  const onlyHere = !!hereChip && s.chips.some((c) => chipKey(c) === chipKey(hereChip));

  const query = useDebounced(s.query, 250);
  const searchable = hasSearchInput(query);
  const results = useQuery({
    queryKey: chatKeys.search(org.id, query),
    queryFn: () => chatApi.search(query, 50),
    enabled: open && searchable,
    placeholderData: (prev) => prev,
  });

  const focusInput = () => requestAnimationFrame(() => inputRef.current?.focus());
  const insert = (stub: string) => {
    s.insert(stub);
    focusInput();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const n = s.suggestions.length;
    if (showSuggestions && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActive((i) => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
    } else if (showSuggestions && (e.key === 'Enter' || e.key === 'Tab') && active >= 0) {
      e.preventDefault();
      s.pick(s.suggestions[active]!);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      s.commit();
    } else if (e.key === 'Backspace' && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
      if (s.removeLast()) e.preventDefault();
    }
  };

  const filtersActive = s.chips.length > 0;
  const placeholder = filtersActive ? tr('search.placeholderMore') : tr('search.placeholder');

  return (
    <Dialog open={open} onClose={onClose} size="lg" title={tr('search.title')}>
      <div className="space-y-3">
        <div className="relative">
          <div
            className="flex min-h-control-md flex-wrap items-center gap-1 rounded-lg border border-border bg-surface py-1.5 pr-1.5 pl-2.5 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                e.preventDefault();
                inputRef.current?.focus();
              }
            }}
          >
            <Search className="mr-1 size-4 shrink-0 text-subtle" aria-hidden />
            {s.chips.map((c) => (
              <SearchChipPill
                key={chipKey(c)}
                chip={c}
                onRemove={() => {
                  s.remove(chipKey(c));
                  inputRef.current?.focus();
                }}
              />
            ))}
            <input
              ref={inputRef}
              value={s.text}
              onChange={(e) => s.setText(e.target.value)}
              onKeyDown={onKeyDown}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              placeholder={placeholder}
              aria-label={tr('search.title')}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showSuggestions}
              aria-controls={listId}
              aria-activedescendant={showSuggestions && active >= 0 ? `${listId}-${active}` : undefined}
              data-autofocus
              autoComplete="off"
              spellCheck={false}
              className="h-7 min-w-[10rem] flex-1 bg-transparent text-sm text-fg placeholder:text-subtle focus:outline-none"
            />
            {(s.text || filtersActive) && (
              <button
                type="button"
                onClick={() => {
                  s.clear();
                  inputRef.current?.focus();
                }}
                aria-label={tr('search.clear')}
                className="ml-auto grid size-control-sm shrink-0 place-items-center rounded-lg text-subtle hover:bg-surface-2 hover:text-fg"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
          {showSuggestions && (
            <ul id={listId} role="listbox" aria-label={tr('search.suggestions')} className="mt-1 max-h-72 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-pop scrollbar-thin">
              {s.suggestions.map((sg, i) => (
                <li
                  key={sg.key}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    s.pick(sg);
                  }}
                  className={cn('flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-fg', i === active && 'bg-surface-2')}
                >
                  <SuggestionContent s={sg} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Menu
            className="max-h-[min(70vh,30rem)] overflow-y-auto scrollbar-thin"
            items={filterMenuItems({
              insert,
              add: (chip) => {
                s.add(chip);
                focusInput();
              },
            })}
            trigger={(p) => (
              <Button {...p} variant="outline" size="sm">
                <SlidersHorizontal className="size-4" />
                {tr('search.filters')}
                <ChevronDown className="size-3.5 text-muted" />
              </Button>
            )}
          />
          {hereChip && (
            <label className="flex items-center gap-2 text-sm text-muted">
              <Switch checked={onlyHere} onChange={(on) => (on ? s.add(hereChip) : s.remove(chipKey(hereChip)))} label={tr('search.onlyHere')} />
              {tr('search.onlyIn', { place: channelLabel ?? tr('search.thisConversation') })}
            </label>
          )}
        </div>

        {s.unresolved.length > 0 && (
          <p className="text-xs text-muted" role="status">
            {tr('search.unresolved')}{' '}
            {s.unresolved.map((t) => (
              <code key={t.start} className="mx-0.5 rounded bg-surface-2 px-1 py-px font-mono text-[11px] text-fg">
                {t.raw}
              </code>
            ))}
            {tr('search.unresolvedHint')}
          </p>
        )}

        {!searchable ? (
          <OperatorHelp onPick={insert} />
        ) : results.isLoading ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : !results.data?.length ? (
          <EmptyState
            icon={<Search />}
            title={tr('search.noResults')}
            description={filtersActive ? tr('search.tooNarrow') : tr('search.tryOther')}
            action={
              filtersActive ? (
                <div className="flex max-w-md flex-wrap items-center justify-center gap-1.5">
                  {s.chips.map((c) => (
                    <SearchChipPill key={chipKey(c)} chip={c} removeFocusable onRemove={() => s.remove(chipKey(c))} />
                  ))}
                  {s.chips.length > 1 && (
                    <Button variant="ghost" size="sm" onClick={() => s.clear()}>
                      {tr('search.clearFilters')}
                    </Button>
                  )}
                </div>
              ) : undefined
            }
          />
        ) : (
          <div>
            <p className="mb-1.5 flex flex-wrap items-center gap-x-1.5 px-1 text-xs text-muted" aria-live="polite">
              <span className="font-medium text-fg tabular-nums">{resultsLabel(results.data.length)}</span>
              {filtersActive && (
                <>
                  <span aria-hidden>·</span>
                  <span>{tr('search.activeFilters', { list: s.chips.map((c) => chipAriaLabel(c)).join(', ') })}</span>
                </>
              )}
              {results.isFetching && <Spinner className="ml-1 size-3" />}
            </p>
            <ul className="space-y-1">
              {results.data.map((hit) => {
                const m = hit.message;
                const Icon = hit.channel.kind === 'private' ? Lock : hit.channel.kind === 'public' ? Hash : MessageCircle;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      className="flex w-full gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface-2"
                      onClick={() => {
                        onClose();
                        void navigate({
                          to: '/chat/$channelId',
                          params: { channelId: hit.channel.id },
                          search: { message: m.id, ...(m.threadId ? { thread: m.threadId } : {}), ...(m.conversationId ? { c: m.conversationId } : {}) },
                        } as never);
                      }}
                    >
                      <AuthorAvatar author={m.author} name={lookup.actorName(m.author)} directory={directory.data} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-xs text-muted">
                          <span className="font-semibold text-fg">{lookup.actorName(m.author)}</span>
                          <Icon className="size-3" />
                          <span className="truncate">{hit.channel.kind === 'public' || hit.channel.kind === 'private' ? hit.channel.name : tr('search.directMessage')}</span>
                          <span className="ml-auto shrink-0">
                            {dayLabel(m.createdAt)} {timeLabel(m.createdAt)}
                          </span>
                        </span>
                        <span className="mt-0.5 line-clamp-3 block text-sm break-words">
                          {snippetParts(hit.snippet.includes('<mark>') ? hit.snippet : markdownToPlain(hit.snippet)).map((part, i) =>
                            part.mark ? (
                              <mark key={i} className="rounded bg-accent-soft px-0.5 text-fg dark:bg-accent/30">
                                {part.text}
                              </mark>
                            ) : (
                              <span key={i}>{part.text}</span>
                            ),
                          )}
                        </span>
                        {m.attachments.length > 0 && (
                          <span className="mt-1 flex flex-wrap gap-1" aria-label={tr('search.attachments')}>
                            {m.attachments.map((a) => {
                              const matched = hit.matchedAttachmentIds?.includes(a.id) ?? false;
                              return (
                                <span
                                  key={a.id}
                                  className={cn(
                                    'inline-flex max-w-[14rem] items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-xs',
                                    matched ? 'border-accent bg-accent-soft text-fg dark:bg-accent/20' : 'border-border bg-surface-2 text-muted',
                                  )}
                                  title={`${a.name} · ${formatBytes(a.size)}`}
                                >
                                  <FileIcon mimeType={a.mimeType} name={a.name} className="size-4 rounded-sm bg-transparent [&>svg]:size-3.5" />
                                  <span className="truncate">{a.name}</span>
                                </span>
                              );
                            })}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Empty field: what can be typed; each row types its operator into the field. */
/** PLQ-633: a hit's author with their photo (a person) or plush face (an agent), not only initials */
function AuthorAvatar({ author, name, directory }: { author: Actor; name: string; directory: Directory | undefined }) {
  if (author.kind === 'agent') {
    const a = directory?.agents.find((x) => x.id === author.id);
    return <Avatar name={name} src={a?.avatar ?? null} slug={a?.slug ?? null} size="sm" kind="agent" />;
  }
  if (author.kind === 'system') return <Avatar name={name} src="🐝" size="sm" kind="agent" />;
  return <Avatar name={name} src={directory?.users.find((x) => x.id === author.id)?.avatarUrl ?? null} size="sm" />;
}

function OperatorHelp({ onPick }: { onPick: (stub: string) => void }) {
  return (
    <div className="py-2">
      <p className="px-1 pb-2 text-sm text-muted">{tr('search.help')}</p>
      <ul className="grid gap-0.5 sm:grid-cols-2">
        {OPERATOR_HELP.map((o) => (
          <li key={o.op}>
            <button
              type="button"
              onClick={() => onPick(o.insert)}
              className="flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <code className="shrink-0 font-mono text-[13px] font-medium text-fg">{o.label}</code>
              <span className="truncate text-xs text-muted">{o.hint}</span>
            </button>
          </li>
        ))}
        <li>
          <span className="flex items-baseline gap-2 px-2 py-1.5">
            <code className="shrink-0 font-mono text-[13px] font-medium text-fg">{tr('search.exact')}</code>
            <span className="truncate text-xs text-muted">{tr('search.exactHint')}</span>
          </span>
        </li>
        <li>
          <span className="flex items-baseline gap-2 px-2 py-1.5">
            <code className="shrink-0 font-mono text-[13px] font-medium text-fg">{tr('search.exclude')}</code>
            <span className="truncate text-xs text-muted">{tr('search.excludeHint')}</span>
          </span>
        </li>
      </ul>
    </div>
  );
}
