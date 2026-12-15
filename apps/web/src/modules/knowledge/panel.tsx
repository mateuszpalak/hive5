import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { SidebarAddButton } from '@/shell';
import { useTree } from './api';
import { useSearchParams } from './components';
import { clean, DocTree, parseFilters } from './tree';
import type { DocFilters } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

const NO_FILTERS: DocFilters = {};

export function NewDocumentAction() {
  const navigate = useNavigate();
  return <SidebarAddButton label={t('newDocument')} onClick={() => void navigate({ to: '/knowledge/new' })} />;
}

export function KnowledgeTreeBlock() {
  const onDocs = useRouterState({ select: (s) => s.location.pathname === '/knowledge' });
  const params = useSearchParams();
  const filters = useMemo(() => (onDocs ? parseFilters(params) : NO_FILTERS), [onDocs, params]);
  const tree = useTree();
  const navigate = useNavigate();
  return (
    <section aria-label={t('documents')}>
      <h3 className="px-2 pb-1 text-xs font-medium text-subtle">{t('documents')}</h3>
      <DocTree counts={tree.data ?? []} filters={filters} current={onDocs} onSelect={(f) => void navigate({ to: '/knowledge', search: clean({ ...f, q: filters.q, mode: filters.mode }) as never })} />
    </section>
  );
}
