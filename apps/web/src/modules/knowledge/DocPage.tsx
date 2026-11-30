import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Bot, Copy, FileText, History, Link2, MoreHorizontal, Pencil, Store, Trash2 } from 'lucide-react';
import { ApiError, platform, useRightSidebarOpen } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Markdown, Menu, Tabs, toast } from '@/ui';
import { useDeleteDoc, useDoc } from './api';
import { ScopeBadge, TagList, TypeBadge, useInternalLinkHandler } from './components';
import { DocDetails } from './DocDetails';
import { HistoryPanel } from './HistoryPanel';
import { formatDateTime, timeAgo } from './labels';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

type Tab = 'content' | 'history';

/** /knowledge/doc/$docId — rendered document, metadata, links, backlinks and history. */
export function DocPage() {
  const { docId } = useParams({ strict: false }) as { docId: string };
  const navigate = useNavigate();
  const detail = useDoc(docId);
  const remove = useDeleteDoc();
  const [tab, setTab] = useState<Tab>('content');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const onLinkClick = useInternalLinkHandler();
  const inSidebar = useRightSidebarOpen();

  if (detail.isLoading) return <FullPageSpinner />;
  if (detail.error || !detail.data) {
    const missing = detail.error instanceof ApiError && detail.error.code === 'not_found';
    return (
      <EmptyState
        className="h-full"
        icon={<FileText />}
        title={missing ? t('theDocumentDoesNotExist2') : t('couldNotLoadTheDocument')}
        description={missing ? t('itMayHaveBeenDeleted') : (detail.error as Error | null)?.message}
        action={<Button onClick={() => void navigate({ to: '/knowledge' })}>{t('backToKnowledge')}</Button>}
      />
    );
  }

  const { doc } = detail.data;
  const copyLink = async () => {
    const url = platform.absoluteUrl(`/knowledge/doc/${doc.id}`);
    await navigator.clipboard.writeText(url);
    toast.success(t('linkCopied'));
  };
  const copyMarkdownLink = async () => {
    await navigator.clipboard.writeText(`[${doc.title}](/knowledge/doc/${doc.id})`);
    toast.success(t('markdownLinkCopied'), { description: t('pasteItIntoAnotherDocument') });
  };

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-border bg-surface px-4 py-3 sm:px-6">
        <div className="flex items-start gap-2">
          <Button variant="ghost" size="icon-sm" aria-label={t('back')} onClick={() => (window.history.length > 1 ? window.history.back() : void navigate({ to: '/knowledge' }))}>
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <TypeBadge type={doc.type} short={false} />
              <ScopeBadge scope={doc.scope} />
              {detail.data.source === 'marketplace' && (
                <Badge>
                  <Store className="size-3" /> {detail.data.sourceSlug}@{detail.data.sourceVersion}
                </Badge>
              )}
            </div>
            <h1 className="mt-1.5 text-xl font-semibold break-words sm:text-2xl">{doc.title}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
              <span className="inline-flex items-center gap-1">
                {doc.author.kind === 'agent' && <Bot className="size-3.5" />}
                {detail.data.authorName}
              </span>
              <span>·</span>
              <span title={formatDateTime(doc.updatedAt)}>{t('changedAgo', { ago: timeAgo(doc.updatedAt) })}</span>
              <span>·</span>
              <button type="button" className="hover:text-fg hover:underline" onClick={() => setTab('history')}>
                {t('version', { version: doc.version })}
              </button>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {detail.data.canEdit && (
              <Button variant="primary" size="sm" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/knowledge/doc/$docId/edit', params: { docId: doc.id } as never })}>
                <span className="hidden sm:inline">{t('edit2')}</span>
              </Button>
            )}
            <Menu
              align="end"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon" aria-label={t('more')}>
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
              items={[
                { label: t('copyLink'), icon: <Copy />, onSelect: () => void copyLink() },
                { label: t('copyALinkToConnect'), icon: <Link2 />, onSelect: () => void copyMarkdownLink() },
                { label: t('versionHistory'), icon: <History />, onSelect: () => setTab('history') },
                ...(detail.data.canDelete ? [{ type: 'separator' as const }, { label: t('deleteDocument'), icon: <Trash2 />, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
              ]}
            />
          </div>
        </div>
        {doc.tags.length > 0 && (
          <div className="mt-2 pl-9">
            <TagList tags={doc.tags} onClick={(tag) => void navigate({ to: '/knowledge', search: { tag } as never })} />
          </div>
        )}
      </header>
      <div className="shrink-0 border-b border-border bg-surface px-2 sm:px-4">
        <Tabs
          items={[
            { id: 'content', label: t('content'), icon: <FileText /> },
            { id: 'history', label: t('history'), icon: <History /> },
          ]}
          value={tab}
          onChange={setTab}
          className="border-b-0"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'content' ? (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 sm:p-6 lg:flex-row">
            <article className="min-w-0 flex-1" onClick={onLinkClick}>
              {doc.body.trim() ? (
                <Markdown className="text-[15px] [&_h1]:text-2xl [&_h2]:text-xl [&_li]:my-0.5 [&_p]:my-2">{doc.body}</Markdown>
              ) : (
                <p className="text-sm text-subtle italic">{t('theDocumentIsEmpty')}</p>
              )}
            </article>
            {/* links, backlinks and metadata: in the right sidebar while it's open (PLQ-444, DocDetailsSection) */}
            {!inSidebar && (
              <aside className="w-full shrink-0 space-y-5 lg:w-72">
                <DocDetails detail={detail.data} />
              </aside>
            )}
          </div>
        ) : (
          <HistoryPanel docId={doc.id} currentVersion={doc.version} canRestore={detail.data.canEdit} />
        )}
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        danger
        loading={remove.isPending}
        title={t('deleteTheDocument')}
        description={t('willBeDeletedAlongWith', { title: doc.title })}
        confirmLabel={t('delete')}
        onConfirm={() =>
          remove.mutate(doc.id, {
            onSuccess: () => {
              toast.success(t('documentDeleted'));
              void navigate({ to: '/knowledge' });
            },
            onError: (err) => toast.error(t('couldNotDelete'), { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}
