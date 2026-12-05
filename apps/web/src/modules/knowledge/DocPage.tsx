import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Bot, Copy, FileText, History, Link2, MoreHorizontal, Pencil, Store, Trash2 } from 'lucide-react';
import { ApiError, platform } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Markdown, Menu, PageHeader, Tabs, toast } from '@/ui';
import { useDeleteDoc, useDoc } from './api';
import { ScopeBadge, TagList, TypeBadge, useInternalLinkHandler } from './components';
import { DocDetails } from './DocDetails';
import { HistoryPanel } from './HistoryPanel';
import { formatDateTime, timeAgo } from './labels';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

type Tab = 'content' | 'history';

/** /knowledge/doc/$docId: rendered document, metadata, links, backlinks and history. */
export function DocPage() {
  const { docId } = useParams({ strict: false }) as { docId: string };
  const navigate = useNavigate();
  const detail = useDoc(docId);
  const remove = useDeleteDoc();
  const [tab, setTab] = useState<Tab>('content');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const onLinkClick = useInternalLinkHandler();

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
      {/* flat header on the content plane (DESIGN.md "Page header"): back, the title, one muted meta line, Edit and "…" on the right */}
      <PageHeader
        width="wide"
        back={
          <Button variant="ghost" size="icon" aria-label={t('back')} title={t('back')} onClick={() => (window.history.length > 1 ? window.history.back() : void navigate({ to: '/knowledge' }))}>
            <ArrowLeft className="size-4" />
          </Button>
        }
        title={<span title={doc.title}>{doc.title}</span>}
        description={
          // one muted line that truncates on a phone (inline text, not a wrapping flex row)
          <>
            {doc.author.kind === 'agent' && <Bot className="mr-1 inline size-3.5 align-[-2px]" />}
            {detail.data.authorName}
            <span aria-hidden> · </span>
            <span title={formatDateTime(doc.updatedAt)}>{t('changedAgo', { ago: timeAgo(doc.updatedAt) })}</span>
            <span aria-hidden> · </span>
            <button type="button" className="hover:text-fg hover:underline" onClick={() => setTab('history')}>
              {t('version', { version: doc.version })}
            </button>
          </>
        }
        actions={
          <>
            {detail.data.canEdit && (
              <Button
                variant="primary"
                icon={<Pencil className="size-4" />}
                aria-label={t('edit2')}
                onClick={() => void navigate({ to: '/knowledge/doc/$docId/edit', params: { docId: doc.id } as never })}
              >
                <span className="hidden sm:inline">{t('edit2')}</span>
              </Button>
            )}
            <Menu
              align="end"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon" aria-label={t('more')} title={t('more')}>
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
          </>
        }
      />
      {/* one row of chips (type, scope, source, tags), then the in-page tabs as pills, on the header's left edge */}
      <div className="mx-auto w-full max-w-6xl shrink-0 space-y-3 px-4 pb-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypeBadge type={doc.type} short={false} />
          <ScopeBadge scope={doc.scope} />
          {detail.data.source === 'marketplace' && (
            <Badge>
              <Store className="size-3" /> {detail.data.sourceSlug}@{detail.data.sourceVersion}
            </Badge>
          )}
          {doc.tags.length > 0 && <TagList tags={doc.tags} onClick={(tag) => void navigate({ to: '/knowledge', search: { tag } as never })} />}
        </div>
        <Tabs
          variant="pill"
          items={[
            { id: 'content', label: t('content'), icon: <FileText /> },
            { id: 'history', label: t('history'), icon: <History /> },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'content' ? (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pt-3 pb-6 sm:px-6 lg:flex-row">
            <article className="min-w-0 flex-1" onClick={onLinkClick}>
              {doc.body.trim() ? (
                <Markdown className="text-[15px] [&_h1]:text-2xl [&_h2]:text-xl [&_li]:my-0.5 [&_p]:my-2">{doc.body}</Markdown>
              ) : (
                <p className="text-sm text-subtle italic">{t('theDocumentIsEmpty')}</p>
              )}
            </article>
            {/* links, backlinks and metadata: beside the document (below it on narrow screens), D61 */}
            <aside aria-label={t('docDetails')} className="w-full shrink-0 space-y-5 lg:w-72">
              <DocDetails detail={detail.data} />
            </aside>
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
