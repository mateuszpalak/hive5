import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Hash, Lock, MessageCircle, Search } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Avatar, cn, Dialog, EmptyState, Input, Spinner, Switch } from '@/ui';
import { FileIcon } from '../attachments/FileIcon';
import { formatBytes } from '../attachments/files';
import { chatApi, chatKeys } from '../api';
import { dayLabel, snippetParts, timeLabel } from '../format';
import { useLookup } from '../hooks';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Full-text search over all readable conversations (optionally only the current channel). */
export function SearchDialog({ open, onClose, channelId, channelLabel }: { open: boolean; onClose: () => void; channelId?: Id; channelLabel?: string }) {
  const { org } = useSession();
  const navigate = useNavigate();
  const lookup = useLookup();
  const [q, setQ] = useState('');
  const [onlyHere, setOnlyHere] = useState(false);
  const query = useDebounced(q.trim(), 250);
  const scope = onlyHere && channelId ? channelId : undefined;
  const results = useQuery({
    queryKey: [...chatKeys.search(org.id, query), scope ?? 'all'],
    queryFn: () => chatApi.search(query, scope),
    enabled: open && query.length > 0,
    placeholderData: (prev) => prev,
  });

  return (
    <Dialog open={open} onClose={onClose} size="lg" title="Szukaj w wiadomościach">
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder='np. wdrożenie "baza danych" -test' className="pl-9" data-autofocus />
        </div>
        {channelId && (
          <label className="flex items-center gap-2 text-sm text-muted">
            <Switch checked={onlyHere} onChange={setOnlyHere} label="Tylko w tej rozmowie" />
            Tylko w {channelLabel ?? 'tej rozmowie'}
          </label>
        )}
        {!query ? (
          <p className="py-8 text-center text-sm text-muted">Wpisz frazę — szukamy we wszystkich kanałach i rozmowach, do których masz dostęp.</p>
        ) : results.isLoading ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : !results.data?.length ? (
          <EmptyState icon={<Search />} title="Nic nie znaleziono" description="Spróbuj innych słów." />
        ) : (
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
                    <Avatar name={lookup.actorName(m.author)} size="sm" kind={m.author.kind === 'agent' ? 'agent' : 'user'} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-xs text-muted">
                        <span className="font-semibold text-fg">{lookup.actorName(m.author)}</span>
                        <Icon className="size-3" />
                        <span className="truncate">{hit.channel.kind === 'public' || hit.channel.kind === 'private' ? hit.channel.name : 'wiadomość prywatna'}</span>
                        <span className="ml-auto shrink-0">
                          {dayLabel(m.createdAt)} {timeLabel(m.createdAt)}
                        </span>
                      </span>
                      <span className="mt-0.5 line-clamp-3 block text-sm break-words">
                        {snippetParts(hit.snippet).map((part, i) =>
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
                        <span className="mt-1 flex flex-wrap gap-1" aria-label="Załączniki">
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
        )}
      </div>
    </Dialog>
  );
}
