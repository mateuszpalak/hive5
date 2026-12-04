import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip, Search } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, Dialog, EmptyState, Input, Spinner, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import type { SharedFile } from '../types';
import { fetchAttachmentFile } from './actions';
import { FileIcon } from './FileIcon';
import { formatBytes, isPreviewableImage } from './files';
import { chatAttachmentMessages } from './messages';
import { useAttachmentSrc } from './useAttachmentSrc';

const { t: tr } = chatAttachmentMessages;

/**
 * "Attach, From Files": pick a file already shared in one of my conversations (the Files
 * section's list, `GET /api/chat/attachments`). A sent attachment belongs to its message, so the
 * picked file is downloaded and uploaded again as a fresh attachment of this draft.
 */
export function FilePickerDialog({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (file: File) => void }) {
  const { org } = useSession();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 200);
    return () => clearTimeout(id);
  }, [q]);

  useEffect(() => {
    if (open) return;
    abort.current?.abort();
    setBusy(null);
    setQ('');
    setDebounced('');
  }, [open]);

  const list = useQuery({ queryKey: chatKeys.sharedFiles(org.id, debounced), queryFn: () => chatApi.sharedFiles(debounced), enabled: open, staleTime: 30_000 });
  const items = list.data?.attachments ?? [];

  const pick = async (item: SharedFile) => {
    if (busy) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(item.attachment.id);
    try {
      const file = await fetchAttachmentFile(item.attachment, ctrl.signal);
      onPick(file);
      onClose();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') toast.error(tr('picker.failed', { name: item.attachment.name }), { description: (err as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={tr('picker.title')} description={tr('picker.description')} size="md">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('picker.search')} aria-label={tr('picker.search')} className="pl-9" autoFocus />
      </div>
      <div className="-mx-1 mt-3 h-[min(22rem,50dvh)] overflow-y-auto px-1">
        {list.isPending ? (
          <div className="grid h-full place-items-center">
            <Spinner />
          </div>
        ) : list.isError ? (
          <EmptyState
            size="sm"
            icon={<Paperclip />}
            title={tr('picker.loadFailed')}
            description={(list.error as Error).message}
            action={
              <Button size="sm" onClick={() => void list.refetch()}>
                {tr('picker.retry')}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState size="sm" icon={<Paperclip />} title={debounced ? tr('picker.noMatch', { q: debounced }) : tr('picker.empty')} description={debounced ? undefined : tr('picker.emptyHint')} />
        ) : (
          <ul aria-label={tr('picker.list')} className="flex flex-col gap-0.5" aria-busy={!!busy}>
            {items.map((item) => (
              <li key={item.attachment.id}>
                <FileRow item={item} busy={busy === item.attachment.id} disabled={!!busy && busy !== item.attachment.id} onPick={() => void pick(item)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function FileRow({ item, busy, disabled, onPick }: { item: SharedFile; busy: boolean; disabled: boolean; onPick: () => void }) {
  const a = item.attachment;
  const image = isPreviewableImage(a);
  const thumb = useAttachmentSrc(image ? (a.thumbnailUrl ?? a.url) : null);
  const place = item.channel.kind === 'public' || item.channel.kind === 'private' ? `#${item.channel.name}` : tr('picker.directMessage');
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={disabled || busy}
      className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
    >
      {image && thumb.src ? <img src={thumb.src} alt="" loading="lazy" className="size-10 shrink-0 rounded-lg bg-surface-2 object-cover" /> : <FileIcon mimeType={a.mimeType} name={a.name} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-fg" title={a.name}>
          {a.name}
        </span>
        <span className="truncate text-xs text-subtle">
          {place} · {formatBytes(a.size)}
        </span>
      </span>
      {busy && <Spinner className="size-4 shrink-0" />}
    </button>
  );
}
