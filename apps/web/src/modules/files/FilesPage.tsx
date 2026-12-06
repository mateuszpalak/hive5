import { useEffect, useMemo, useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, MessageSquare, Paperclip } from 'lucide-react';
import type { Attachment } from '@hive/contracts';
import { apiUrl, platform, useSession, useWsEvent } from '@/shell';
import { Button, cn, Dialog, EmptyState, ListEmpty, ListGroup, ListRow, NavTabs, PageHeader, SectionToolbar, Spinner, toast } from '@/ui';
import { filesApi, filesKeys, type FilesFilter } from './api';
import { formatBytes, isImage, messageSearch, placeLabel, postedLabel } from './format';
import { filesMessages } from './messages';
import { FILE_TABS, type FilesTab } from './tabs';
import type { FileItem } from './types';
import { useFileSrc } from './useFileSrc';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

async function download(a: Attachment) {
  try {
    if (platform.isNative) {
      const { url } = await filesApi.link(a.id, { download: true });
      await platform.openExternal(url);
      return;
    }
    const link = document.createElement('a');
    link.href = apiUrl(`${a.url}?download=1`);
    link.download = a.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (err) {
    toast.error(filesMessages.t('downloadFailed'), { description: (err as Error).message });
  }
}

async function openOriginal(a: Attachment) {
  try {
    if (platform.isNative) await platform.openExternal((await filesApi.link(a.id, {})).url);
    else window.open(apiUrl(a.url), '_blank', 'noopener,noreferrer');
  } catch (err) {
    toast.error(filesMessages.t('openFailed'), { description: (err as Error).message });
  }
}

function KindIcon({ a, className }: { a: Attachment; className?: string }) {
  const m = a.mimeType;
  const Icon = m.startsWith('image/')
    ? FileImage
    : m.startsWith('video/')
      ? FileVideo
      : m.startsWith('audio/')
        ? FileAudio
        : m === 'application/pdf' || /word|opendocument\.text/.test(m)
          ? FileText
          : /sheet|excel|csv/.test(m)
            ? FileSpreadsheet
            : /zip|tar|gzip|7z|rar/.test(m)
              ? FileArchive
              : m.startsWith('text/') || /json|yaml|xml/.test(m)
                ? FileCode
                : File;
  return <Icon className={className} aria-hidden />;
}

/** /files: every file shared in conversations the user can read (search, type filter, preview). */
export function FilesPage() {
  const { t } = filesMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  // the type filter is in the URL (`?kind=`): the screen's tabs set it (D59)
  const search = useSearch({ strict: false }) as { kind?: FilesTab };
  const tab: FilesTab = search.kind ?? 'all';
  const [preview, setPreview] = useState<FileItem | null>(null);
  const q = useDebounced(text.trim(), 250);
  const filter: FilesFilter = { q, kind: tab === 'all' ? null : tab };

  const list = useInfiniteQuery({
    queryKey: filesKeys.list(org.id, filter),
    queryFn: ({ pageParam }) => filesApi.list(filter, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore ? last.attachments.at(-1)?.postedAt : undefined),
    placeholderData: (prev) => prev,
  });
  const directory = useQuery({ queryKey: filesKeys.directory(org.id), queryFn: filesApi.directory, staleTime: 5 * 60_000 });
  const nameOf = useMemo(() => {
    const users = new Map(directory.data?.users.map((u) => [u.id, u.name]));
    const agents = new Map(directory.data?.agents.map((a) => [a.id, a.name]));
    return (item: FileItem) =>
      item.author.kind === 'user' ? (users.get(item.author.id) ?? t('author.user')) : item.author.kind === 'agent' ? (agents.get(item.author.id) ?? t('author.agent')) : t('author.system');
  }, [directory.data, t]);

  // new / deleted messages change the list
  const refresh = () => void qc.invalidateQueries({ queryKey: ['files', 'list', org.id] });
  useWsEvent('chat.message.created', ({ message }) => message.attachments.length > 0 && refresh());
  useWsEvent('chat.message.deleted', () => refresh());

  const items = list.data?.pages.flatMap((p) => p.attachments) ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader width="wide" title={t('nav')} description={t('page.description')} />
      <NavTabs<FilesTab>
        width="wide"
        label={t('tabs.label')}
        value={tab}
        items={FILE_TABS.map(({ id, label, icon }) => ({ id, label, icon, to: '/files', ...(id === 'all' ? {} : { search: { kind: id } }) }))}
      />
      <SectionToolbar width="wide" search={{ value: text, onChange: setText, placeholder: t('search.placeholder'), label: t('search.label'), hint: t('search.hint') }} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
          {list.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : list.isError ? (
            <ListEmpty action={<Button onClick={() => void list.refetch()}>{t('retry')}</Button>}>{t('loadFailed')}</ListEmpty>
          ) : items.length === 0 ? (
            q || tab !== 'all' ? (
              <ListEmpty>{t('noResultsHint')}</ListEmpty>
            ) : (
              // the very first visit, nothing shared yet: a brand moment (D68 / D69)
              <EmptyState icon={<Paperclip />} title={t('empty')} description={t('emptyHint')} />
            )
          ) : (
            <>
              {/* D69: images are a picture grid (the thumbnails are the point); every other view is a grouped list */}
              {tab === 'image' ? (
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3" aria-label={t('list.label')}>
                  {items.map((item) => (
                    <FileTile key={item.attachment.id} item={item} author={nameOf(item)} onPreview={() => setPreview(item)} />
                  ))}
                </ul>
              ) : (
                <ListGroup aria-label={t('list.label')}>
                  {items.map((item) => (
                    <FileRow key={item.attachment.id} item={item} author={nameOf(item)} onPreview={() => setPreview(item)} />
                  ))}
                </ListGroup>
              )}
              {list.hasNextPage && (
                <div className="mt-4 flex justify-center">
                  <Button variant="outline" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                    {t('showMore')}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <PreviewDialog item={preview} author={preview ? nameOf(preview) : ''} onClose={() => setPreview(null)} />
    </div>
  );
}

function FileTile({ item, author, onPreview }: { item: FileItem; author: string; onPreview: () => void }) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  const image = isImage(a);
  const thumb = useFileSrc(image ? (a.thumbnailUrl ?? a.url) : null);
  return (
    <li className="group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-faint bg-surface transition-colors hover:border-border">
      <button
        type="button"
        onClick={image ? onPreview : () => void openOriginal(a)}
        aria-label={image ? t('preview', { name: a.name }) : t('open', { name: a.name })}
        className="relative grid h-36 w-full shrink-0 place-items-center overflow-hidden bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {image && thumb ? <img src={thumb} alt={a.name} loading="lazy" className="absolute inset-0 size-full object-cover" /> : <KindIcon a={a} className="size-10 text-muted" />}
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 p-3">
        <span className="truncate text-sm font-medium" title={a.name}>
          {a.name}
        </span>
        <span className="truncate text-xs text-subtle">
          {formatBytes(a.size)} · {postedLabel(item.postedAt)}
        </span>
        <span className="truncate text-xs text-muted" title={t('authorIn', { author, place: placeLabel(item) })}>
          {author} · {placeLabel(item)}
        </span>
        <div className="mt-2 flex items-center gap-1">
          <Link to="/chat/$channelId" params={{ channelId: item.channel.id }} search={messageSearch(item) as never} className={CONVERSATION_LINK}>
            <MessageSquare className="size-3.5" /> {t('showInConversation')}
          </Link>
          <Button variant="ghost" size="icon" className="ml-auto" aria-label={t('downloadName', { name: a.name })} title={t('download')} onClick={() => void download(a)}>
            <Download className="size-4" />
          </Button>
        </div>
      </div>
    </li>
  );
}

/** the "Show in the conversation" link of a tile or a row: a ghost control, 28 px (40 on touch) */
const CONVERSATION_LINK =
  'inline-flex h-control-md items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

/** D69: one file as a row of the grouped list; the row opens the preview (images) or the original */
function FileRow({ item, author, onPreview }: { item: FileItem; author: string; onPreview: () => void }) {
  const { t } = filesMessages.useT();
  const a = item.attachment;
  const image = isImage(a);
  const thumb = useFileSrc(image ? (a.thumbnailUrl ?? a.url) : null);
  return (
    <ListRow
      onClick={image ? onPreview : () => void openOriginal(a)}
      label={image ? t('preview', { name: a.name }) : t('open', { name: a.name })}
      leading={
        image && thumb ? (
          <img src={thumb} alt={a.name} loading="lazy" className="size-8 overflow-hidden rounded-md bg-surface-2 object-cover text-transparent" />
        ) : (
          <span className="grid size-8 place-items-center rounded-md bg-surface-2 text-muted">
            <KindIcon a={a} className="size-4" />
          </span>
        )
      }
      title={<span title={a.name}>{a.name}</span>}
      description={
        <>
          <span>
            {formatBytes(a.size)} · {postedLabel(item.postedAt)}
          </span>
          {' · '}
          <span title={t('authorIn', { author, place: placeLabel(item) })}>
            {author} · {placeLabel(item)}
          </span>
        </>
      }
      actions={
        <>
          <Link to="/chat/$channelId" params={{ channelId: item.channel.id }} search={messageSearch(item) as never} aria-label={t('showInConversation')} className={CONVERSATION_LINK}>
            <MessageSquare className="size-3.5" /> <span className="hidden sm:inline">{t('showInConversation')}</span>
          </Link>
          <Button variant="ghost" size="icon" aria-label={t('downloadName', { name: a.name })} title={t('download')} onClick={() => void download(a)}>
            <Download className="size-4" />
          </Button>
        </>
      }
    />
  );
}

function PreviewDialog({ item, author, onClose }: { item: FileItem | null; author: string; onClose: () => void }) {
  const { t } = filesMessages.useT();
  const src = useFileSrc(item ? item.attachment.url : null);
  const a = item?.attachment;
  return (
    <Dialog
      open={!!item}
      onClose={onClose}
      size="xl"
      title={a?.name ?? ''}
      description={item ? `${author} · ${placeLabel(item)} · ${formatBytes(item.attachment.size)}${a?.width && a.height ? ` · ${a.width}×${a.height}` : ''}` : undefined}
      footer={
        a && (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button variant="ghost" icon={<ExternalLink className="size-4" />} onClick={() => void openOriginal(a)}>
              {t('openOriginal')}
            </Button>
            <Button variant="primary" icon={<Download className="size-4" />} onClick={() => void download(a)}>
              {t('download')}
            </Button>
          </div>
        )
      }
    >
      <div className={cn('grid min-h-48 place-items-center rounded-lg bg-surface-2')}>
        {src ? <img src={src} alt={a?.name ?? ''} className="max-h-[70dvh] max-w-full object-contain" /> : <Spinner />}
      </div>
    </Dialog>
  );
}
