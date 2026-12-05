import { useNavigate } from '@tanstack/react-router';
import { DocMiniList, SectionTitle } from './components';
import { formatDateTime, TYPE_LABEL } from './labels';
import type { DocDetail } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

/** A document's links, backlinks and metadata: the doc page's details, beside the document (D61). */
export function DocDetails({ detail }: { detail: DocDetail }) {
  const navigate = useNavigate();
  const open = (id: string) => void navigate({ to: '/knowledge/doc/$docId', params: { docId: id } as never });
  const { doc } = detail;
  return (
    <>
      <div>
        <SectionTitle>{t('links', { count: detail.links.length })}</SectionTitle>
        <DocMiniList docs={detail.links} empty={t('thisDocumentDoesNotLink')} onOpen={open} label={t('links', { count: detail.links.length })} />
      </div>
      <div>
        <SectionTitle>{t('backlinks', { length: detail.backlinks.length })}</SectionTitle>
        <DocMiniList docs={detail.backlinks} empty={t('noDocumentPointsToThis')} onOpen={open} label={t('backlinks', { length: detail.backlinks.length })} />
      </div>
      <div className="rounded-xl bg-fill px-4 py-3 text-xs text-muted">
        <p>
          <span className="font-medium text-fg">{TYPE_LABEL[doc.type]}</span> · {t('createdAt', { date: formatDateTime(doc.createdAt) })}
        </p>
        {detail.source === 'marketplace' && <p className="mt-1">{t('rulesInstalledFromTheMarketplace')}</p>}
      </div>
    </>
  );
}
