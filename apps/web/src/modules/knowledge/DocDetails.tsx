import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Spinner } from '@/ui';
import { useDoc } from './api';
import { DocMiniList, SectionTitle } from './components';
import { formatDateTime, TYPE_LABEL } from './labels';
import type { DocDetail } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

/** A document's links, backlinks and metadata — the doc page's details (right sidebar or in place). */
export function DocDetails({ detail }: { detail: DocDetail }) {
  const navigate = useNavigate();
  const open = (id: string) => void navigate({ to: '/knowledge/doc/$docId', params: { docId: id } as never });
  const { doc } = detail;
  return (
    <>
      <div>
        <SectionTitle>{t('links', { count: detail.links.length })}</SectionTitle>
        <DocMiniList docs={detail.links} empty={t('thisDocumentDoesNotLink')} onOpen={open} />
      </div>
      <div>
        <SectionTitle>{t('backlinks', { length: detail.backlinks.length })}</SectionTitle>
        <DocMiniList docs={detail.backlinks} empty={t('noDocumentPointsToThis')} onOpen={open} />
      </div>
      <div className="rounded-xl border border-border bg-surface p-3 text-xs text-muted">
        <p>
          <span className="font-medium text-fg">{TYPE_LABEL[doc.type]}</span> · {t('createdAt', { date: formatDateTime(doc.createdAt) })}
        </p>
        {detail.source === 'marketplace' && <p className="mt-1">{t('rulesInstalledFromTheMarketplace')}</p>}
      </div>
    </>
  );
}

const DOC_PATH = /^\/knowledge\/doc\/([^/]+)$/;
export const isDocPath = (pathname: string): boolean => DOC_PATH.test(pathname);

/** The Wiedza right sidebar on a document (PLQ-444): its details, from the route's doc id. */
export function DocDetailsSection() {
  const docId = useRouterState({ select: (s) => DOC_PATH.exec(s.location.pathname)?.[1] });
  const detail = useDoc(docId);
  if (detail.isLoading) return <Spinner />;
  if (!detail.data) return null;
  return <DocDetails detail={detail.data} />;
}
