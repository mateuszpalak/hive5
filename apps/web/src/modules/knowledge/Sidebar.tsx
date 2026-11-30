import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { SidebarHeading, SidebarLink, SidebarNavGroup } from '@/shell';
import { useTree } from './api';
import { SECTIONS, useSearchParams } from './components';
import { clean, DocTree, parseFilters } from './tree';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

/** The Knowledge section sidebar's pages (PLQ-445): Documents, Code, My memory, Project guidelines, MCP. */
export function KnowledgePagesSection() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // documents (list, a doc, the editor) are under /knowledge itself
  const current = SECTIONS.find((s) => s.to !== '/knowledge' && (pathname === s.to || pathname.startsWith(`${s.to}/`)))?.id ?? 'docs';
  return (
    <SidebarNavGroup>
      {SECTIONS.map((s) => (
        <SidebarLink key={s.id} to={s.to} active={s.id === current} icon={s.icon} label={s.label} />
      ))}
    </SidebarNavGroup>
  );
}

/**
 * The Wiedza section sidebar: the docs tree (scope / project / type / tags). On the docs list it
 * shows and sets the list's filters; on the other knowledge pages a pick opens the filtered list.
 */
export function KnowledgeTreeSection() {
  const onDocs = useRouterState({ select: (s) => s.location.pathname === '/knowledge' });
  const params = useSearchParams();
  const filters = useMemo(() => (onDocs ? parseFilters(params) : {}), [onDocs, params]);
  const tree = useTree();
  const navigate = useNavigate();
  return (
    <div>
      <SidebarHeading>{t('documents')}</SidebarHeading>
      <div className="on-chrome">
        <DocTree counts={tree.data ?? []} filters={filters} idle={!onDocs} onSelect={(f) => void navigate({ to: '/knowledge', search: clean({ ...f, q: filters.q, mode: filters.mode }) as never })} />
      </div>
    </div>
  );
}
