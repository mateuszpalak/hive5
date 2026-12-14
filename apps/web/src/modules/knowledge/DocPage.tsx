import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Bot, Copy, FileText, History, Link2, MoreHorizontal, Pencil, Store, Trash2 } from 'lucide-react';
import { ApiError, platform, useMediaQuery, useBreadcrumbTail } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Markdown, Menu, Tabs, toast } from '@/ui';
import { useDeleteDoc, useDoc } from './api';
import { ScopeBadge, TagList, TypeBadge, useInternalLinkHandler, useScopeLabel } from './components';
import { DocInspector } from './DocInspector';
import { HistoryPanel } from './HistoryPanel';
import { formatDateTime, timeAgo } from './labels';
import type { DocDetail } from './types';
import { knowledgeMessages } from './messages';
import { docMessages } from './doc.messages';

const { t } = knowledgeMessages;
const { t: td } = docMessages;

type Tab = 'content' | 'history';

function DocBar({ detail, tab, onTab, onDelete }: { detail: DocDetail; tab: Tab; onTab: (tab: Tab) => void; onDelete: () => void }) {
  const navigate = useNavigate();
  const scopeLabel = useScopeLabel();
  const { doc } = detail;
  const copyLink = async () => {
    await navigator.clipboard.writeText(platform.absoluteUrl(`/knowledge/doc/${doc.id}`));
    toast.success(t('linkCopied'));
  };
  const copyMarkdownLink = async () => {
    await navigator.clipboard.writeText(`[${doc.title}](/knowledge/doc/${doc.id})`);
    toast.success(t('markdownLinkCopied'), { description: t('pasteItIntoAnotherDocument') });
  };
  const scopeSearch = doc.scope.kind === 'project' ? { scope: 'project', projectId: doc.scope.projectId } : { scope: doc.scope.kind };
  return (
    <div className="flex min-h-topbar shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-1.5 pr-2 pl-2 sm:pr-4 sm:pl-3">
      <Button variant="ghost" size="icon-sm" aria-label={t('back')} title={t('back')} onClick={() => (window.history.length > 1 ? window.history.back() : void navigate({ to: '/knowledge' }))}>
        <ArrowLeft className="size-4" />
      </Button>
      <nav aria-label={td('breadcrumb')} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <Link to="/knowledge" className="shrink-0 text-muted hover:text-ink max-sm:hidden">
          {t('knowledge')}
        </Link>
        <span className="text-subtle max-sm:hidden" aria-hidden>
          /
        </span>
        <Link to="/knowledge" search={scopeSearch as never} className="max-w-40 shrink-0 truncate text-muted hover:text-ink">
          {scopeLabel(doc.scope)}
        </Link>
        <span className="text-subtle" aria-hidden>
          /
        </span>
        <span aria-current="page" className="min-w-0 truncate text-ink" title={doc.title}>
          {doc.title}
        </span>
      </nav>
      <Tabs
        variant="segmented"
        items={[
          { id: 'content', label: td('document'), icon: <FileText /> },
          { id: 'history', label: t('history'), icon: <History /> },
        ]}
        value={tab}
        onChange={onTab}
      />
      {detail.canEdit && (
        <Button icon={<Pencil className="size-3.5" />} aria-label={t('edit2')} onClick={() => void navigate({ to: '/knowledge/doc/$docId/edit', params: { docId: doc.id } as never })}>
          <span className="max-sm:hidden">{t('edit2')}</span>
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
          { label: t('versionHistory'), icon: <History />, onSelect: () => onTab('history') },
          ...(detail.canDelete ? [{ type: 'separator' as const }, { label: t('deleteDocument'), icon: <Trash2 />, danger: true, onSelect: onDelete }] : []),
        ]}
      />
    </div>
  );
}

function DocArticle({ detail, onHistory }: { detail: DocDetail; onHistory: () => void }) {
  const navigate = useNavigate();
  const onLinkClick = useInternalLinkHandler();
  const { doc } = detail;
  return (
    <article className="px-4 py-6 sm:px-10 sm:py-8 xl:px-14" onClick={onLinkClick}>
      <div className="max-w-[640px]">
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <TypeBadge type={doc.type} short={false} />
          <ScopeBadge scope={doc.scope} />
          {detail.source === 'marketplace' && (
            <Badge>
              <Store className="size-3" /> {detail.sourceSlug}@{detail.sourceVersion}
            </Badge>
          )}
          {doc.tags.length > 0 && <TagList tags={doc.tags} onClick={(tag) => void navigate({ to: '/knowledge', search: { tag } as never })} />}
        </div>
        <h1 className="text-2xl font-semibold break-words">{doc.title}</h1>
        <p className="mt-1.5 text-sm text-muted">
          {doc.author.kind === 'agent' && <Bot className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />}
          {detail.authorName}
          <span aria-hidden> · </span>
          <span title={formatDateTime(doc.updatedAt)}>{t('changedAgo', { ago: timeAgo(doc.updatedAt) })}</span>
          <span aria-hidden> · </span>
          <button type="button" className="hover:text-ink hover:underline" onClick={onHistory}>
            {t('version', { version: doc.version })}
          </button>
        </p>
        <div className="mt-6">
          {doc.body.trim() ? (
            <Markdown className="text-base [&_h1]:text-xl [&_h2]:mt-6 [&_h2]:text-[15px] [&_li]:my-0.5 [&_p]:my-2 [&_p]:leading-relaxed">{doc.body}</Markdown>
          ) : (
            <p className="text-sm text-subtle italic">{t('theDocumentIsEmpty')}</p>
          )}
        </div>
      </div>
    </article>
  );
}

export function DocPage() {
  const { docId } = useParams({ strict: false }) as { docId: string };
  const navigate = useNavigate();
  const detail = useDoc(docId);
  const remove = useDeleteDoc();
  const [tab, setTab] = useState<Tab>('content');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const side = useMediaQuery('(min-width: 64rem)');
  useBreadcrumbTail(detail.data?.doc.title);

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
  const showHistory = () => setTab('history');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DocBar detail={detail.data} tab={tab} onTab={setTab} onDelete={() => setConfirmDelete(true)} />
      {tab === 'content' ? (
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto">
            <DocArticle detail={detail.data} onHistory={showHistory} />
            {!side && (
              <aside aria-label={t('docDetails')} className="border-t border-line px-4 py-5 sm:px-10">
                <DocInspector detail={detail.data} onHistory={showHistory} />
              </aside>
            )}
          </div>
          {side && (
            <aside aria-label={t('docDetails')} className="w-[300px] shrink-0 overflow-y-auto border-l border-line bg-panel px-[18px] py-4 scrollbar-thin">
              <DocInspector detail={detail.data} onHistory={showHistory} />
            </aside>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <HistoryPanel docId={doc.id} currentVersion={doc.version} canRestore={detail.data.canEdit} />
        </div>
      )}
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
