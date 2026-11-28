import { useMemo } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { SidebarHeading } from '@/shell';
import { useTree } from './api';
import { useSearchParams } from './components';
import { clean, DocTree, parseFilters } from './tree';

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
      <SidebarHeading>Dokumenty</SidebarHeading>
      <div className="on-chrome">
        <DocTree
          counts={tree.data ?? []}
          filters={filters}
          idle={!onDocs}
          onSelect={(f) => void navigate({ to: '/knowledge', search: clean({ ...f, q: filters.q, mode: filters.mode }) as never })}
        />
      </div>
    </div>
  );
}
