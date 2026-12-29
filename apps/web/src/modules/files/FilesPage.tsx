import { useMemo, useState } from 'react';
import { useSearch } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, Paperclip } from 'lucide-react';
import { useAttachmentSrc, useMediaQuery, useSession, useWsEvent, useDebounced } from '@/shell';
import { Button, Dialog, EmptyState, ListEmpty, ListGroup, NavTabs, PageHeader, SectionToolbar, Spinner } from '@/ui';
import { download, openOriginal } from './actions';
import { filesApi, filesKeys, type FilesFilter } from './api';
import { FileDetails, FileInspector } from './FileInspector';
import { FileRow, FileTile } from './FileParts';
import { formatBytes, placeLabel } from './format';
import { filesMessages } from './messages';
import { FILE_TABS, type FilesTab } from './tabs';
import type { FileItem } from './types';

const WIDE_QUERY = '(min-width: 80rem)';

export function FilesPage() {
  const { t } = filesMessages.useT();
  const { org } = useSession();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const search = useSearch({ strict: false }) as { kind?: FilesTab };
  const tab: FilesTab = search.kind ?? 'all';
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const wide = useMediaQuery(WIDE_QUERY);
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

  const refresh = () => void qc.invalidateQueries({ queryKey: ['files', 'list', org.id] });
  useWsEvent('chat.message.created', ({ message }) => message.attachments.length > 0 && refresh());
  useWsEvent('chat.message.deleted', () => refresh());

  const items = list.data?.pages.flatMap((p) => p.attachments) ?? [];
  const selected = selectedId ? items.find((i) => i.attachment.id === selectedId) : undefined;
  const close = () => setSelectedId(null);
  const entryProps = (item: FileItem) => ({ item, author: nameOf(item), selected: item.attachment.id === selectedId, onSelect: () => setSelectedId(item.attachment.id) });

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader width="wide" title={t('nav')} description={t('page.description')} />
        <NavTabs<FilesTab>
          width="wide"
          className="md:hidden"
          label={t('tabs.label')}
          value={tab}
          items={FILE_TABS.map(({ id, label, icon }) => ({ id, label, icon, to: '/files', ...(id === 'all' ? {} : { search: { kind: id } }) }))}
        />
        <SectionToolbar width="wide" search={{ value: text, onChange: setText, placeholder: t('search.placeholder'), label: t('search.label'), hint: t('search.hint') }} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-4 pt-2 pb-6 sm:px-6">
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
                <EmptyState icon={<Paperclip />} title={t('empty')} description={t('emptyHint')} />
              )
            ) : (
              <>
                {tab === 'image' ? (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10.5rem),1fr))] gap-3" aria-label={t('list.label')}>
                    {items.map((item) => (
                      <FileTile key={item.attachment.id} {...entryProps(item)} />
                    ))}
                  </ul>
                ) : (
                  <ListGroup aria-label={t('list.label')}>
                    {items.map((item) => (
                      <FileRow key={item.attachment.id} {...entryProps(item)} />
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
      </div>
      {wide && selected && <FileInspector key={selected.attachment.id} item={selected} author={nameOf(selected)} onClose={close} onPreview={() => setPreview(selected)} />}
      <Dialog open={!wide && !!selected} onClose={close} title={selected?.attachment.name ?? ''}>
        {selected && <FileDetails item={selected} author={nameOf(selected)} onPreview={() => setPreview(selected)} />}
      </Dialog>
      <PreviewDialog item={preview} author={preview ? nameOf(preview) : ''} onClose={() => setPreview(null)} />
    </div>
  );
}

function PreviewDialog({ item, author, onClose }: { item: FileItem | null; author: string; onClose: () => void }) {
  const { t } = filesMessages.useT();
  const { src } = useAttachmentSrc(item ? item.attachment.url : null);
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
      <div className="grid min-h-48 place-items-center rounded-lg bg-raised">{src ? <img src={src} alt={a?.name ?? ''} className="max-h-[70dvh] max-w-full object-contain" /> : <Spinner />}</div>
    </Dialog>
  );
}
