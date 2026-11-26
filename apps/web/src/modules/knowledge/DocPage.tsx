import { useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Bot, Copy, FileText, History, Link2, MoreHorizontal, Pencil, Store, Trash2 } from 'lucide-react';
import { ApiError, platform } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Markdown, Menu, Tabs, toast } from '@/ui';
import { useDeleteDoc, useDoc } from './api';
import { DocMiniList, ScopeBadge, SectionTitle, TagList, TypeBadge, useInternalLinkHandler } from './components';
import { HistoryPanel } from './HistoryPanel';
import { TYPE_LABEL, formatDateTime, timeAgo } from './labels';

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

  if (detail.isLoading) return <FullPageSpinner />;
  if (detail.error || !detail.data) {
    const missing = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <EmptyState
        className="h-full"
        icon={<FileText />}
        title={missing ? 'Dokument nie istnieje' : 'Nie udało się wczytać dokumentu'}
        description={missing ? 'Mógł zostać usunięty albo nie masz do niego dostępu.' : (detail.error as Error | null)?.message}
        action={<Button onClick={() => void navigate({ to: '/knowledge' })}>Wróć do wiedzy</Button>}
      />
    );
  }

  const { doc } = detail.data;
  const open = (id: string) => void navigate({ to: '/knowledge/doc/$docId', params: { docId: id } as never });
  const copyLink = async () => {
    const url = platform.absoluteUrl(`/knowledge/doc/${doc.id}`);
    await navigator.clipboard.writeText(url);
    toast.success('Skopiowano link');
  };
  const copyMarkdownLink = async () => {
    await navigator.clipboard.writeText(`[${doc.title}](/knowledge/doc/${doc.id})`);
    toast.success('Skopiowano link markdown', { description: 'Wklej go w innym dokumencie, aby je powiązać.' });
  };

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-border bg-surface px-4 py-3 sm:px-6">
        <div className="flex items-start gap-2">
          <Button variant="ghost" size="icon-sm" aria-label="Wróć" onClick={() => (window.history.length > 1 ? window.history.back() : void navigate({ to: '/knowledge' }))}>
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <TypeBadge type={doc.type} short={false} />
              <ScopeBadge scope={doc.scope} />
              {detail.data.source === 'marketplace' && (
                <Badge tone="info">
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
              <span title={formatDateTime(doc.updatedAt)}>zmieniono {timeAgo(doc.updatedAt)}</span>
              <span>·</span>
              <button type="button" className="hover:text-fg hover:underline" onClick={() => setTab('history')}>
                wersja {doc.version}
              </button>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {detail.data.canEdit && (
              <Button variant="primary" size="sm" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/knowledge/doc/$docId/edit', params: { docId: doc.id } as never })}>
                <span className="hidden sm:inline">Edytuj</span>
              </Button>
            )}
            <Menu
              align="end"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="icon" aria-label="Więcej">
                  <MoreHorizontal className="size-4" />
                </Button>
              )}
              items={[
                { label: 'Kopiuj link', icon: <Copy />, onSelect: () => void copyLink() },
                { label: 'Kopiuj link do powiązania', icon: <Link2 />, onSelect: () => void copyMarkdownLink() },
                { label: 'Historia wersji', icon: <History />, onSelect: () => setTab('history') },
                ...(detail.data.canDelete ? [{ type: 'separator' as const }, { label: 'Usuń dokument', icon: <Trash2 />, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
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
            { id: 'content', label: 'Treść', icon: <FileText /> },
            { id: 'history', label: 'Historia', icon: <History /> },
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
                <p className="text-sm text-subtle italic">Dokument jest pusty.</p>
              )}
            </article>
            <aside className="w-full shrink-0 space-y-5 lg:w-72">
              <div>
                <SectionTitle>Linki ({detail.data.links.length})</SectionTitle>
                <DocMiniList docs={detail.data.links} empty="Ten dokument nie linkuje do innych." onOpen={open} />
              </div>
              <div>
                <SectionTitle>Powiązania zwrotne ({detail.data.backlinks.length})</SectionTitle>
                <DocMiniList docs={detail.data.backlinks} empty="Żaden dokument nie wskazuje na ten." onOpen={open} />
              </div>
              <div className="rounded-xl border border-border bg-surface p-3 text-xs text-muted">
                <p>
                  <span className="font-medium text-fg">{TYPE_LABEL[doc.type]}</span> · utworzono {formatDateTime(doc.createdAt)}
                </p>
                {detail.data.source === 'marketplace' && <p className="mt-1">Zasady zainstalowane z marketplace są tylko do odczytu — aktualizuj je w marketplace.</p>}
              </div>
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
        title="Usunąć dokument?"
        description={`„${doc.title}” zostanie usunięty wraz z historią wersji. Tej operacji nie można cofnąć.`}
        confirmLabel="Usuń"
        onConfirm={() =>
          remove.mutate(doc.id, {
            onSuccess: () => {
              toast.success('Dokument usunięty');
              void navigate({ to: '/knowledge' });
            },
            onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}
