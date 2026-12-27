import type { ReactNode } from 'react';
import { BookOpen, Brain, Building2, FolderKanban, Lock } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import { collapseList, SidebarMore, useSession, useSidebarExpanded } from '@/shell';
import { cn } from '@/ui';
import { useTags } from './api';
import { TYPE_SHORT } from './labels';
import { PanelFold } from './PanelFold';
import { DOC_TYPES, type DocFilters, type ScopeKind, type TreeCount } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

const SCOPES: ScopeKind[] = ['org', 'project', 'user', 'agent'];

export function parseFilters(p: Record<string, string | undefined>): DocFilters {
  return {
    scope: SCOPES.includes(p['scope'] as ScopeKind) ? (p['scope'] as ScopeKind) : undefined,
    projectId: p['projectId'],
    type: (DOC_TYPES as readonly string[]).includes(p['type'] ?? '') ? (p['type'] as KnowledgeDocType) : undefined,
    tag: p['tag'],
    q: p['q'],
  };
}

export function clean(f: DocFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;
}

function sum(counts: TreeCount[], pred: (c: TreeCount) => boolean): number {
  return counts.reduce((acc, c) => (pred(c) ? acc + c.count : acc), 0);
}

function TreeNode({ icon, label, count, active, pressed, onClick }: { icon?: ReactNode; label: ReactNode; count?: number; active?: boolean; pressed?: boolean; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-current={active ? 'page' : undefined}
        aria-pressed={pressed}
        className={cn(
          'flex min-h-7 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch [&_svg]:size-3.5 [&_svg]:text-subtle',
          active || pressed ? 'bg-selected text-ink' : 'text-muted hover:bg-selected hover:text-ink',
        )}
      >
        {icon && <span className="shrink-0">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && count > 0 && <span className="text-xs text-subtle tabular-nums">{count}</span>}
      </button>
    </li>
  );
}

const PROJECT_LIMIT = 5;

function filterSummary(filters: DocFilters): string | undefined {
  const active = [filters.type && TYPE_SHORT[filters.type], filters.tag && `#${filters.tag}`].filter(Boolean);
  return active.length > 0 ? active.join(', ') : undefined;
}

export interface DocTreeProps {
  counts: TreeCount[];
  filters: DocFilters;
  onSelect: (f: DocFilters) => void;
  current?: boolean;
  filterOpen?: boolean;
}

export function DocTree({ counts, filters, onSelect, current = true, filterOpen = false }: DocTreeProps) {
  const { projects } = useSession();
  const [allProjects, toggleProjects] = useSidebarExpanded('knowledge.projects');
  const { shown, hidden } = allProjects ? { shown: projects, hidden: 0 } : collapseList(projects, PROJECT_LIMIT, (p) => p.id === filters.projectId);
  const isScope = (s: ScopeKind) => current && filters.scope === s && !filters.projectId;
  const scopeCount = (s: ScopeKind) => sum(counts, (c) => c.scope === s);

  return (
    <nav aria-label={tr('knowledgeTree')} className="space-y-3">
      <ul className="space-y-0.5">
        <TreeNode icon={<BookOpen />} label={tr('all')} count={sum(counts, () => true)} active={current && !filters.scope && !filters.projectId} onClick={() => onSelect({})} />
        <TreeNode icon={<Building2 />} label={tr('organization')} count={scopeCount('org')} active={isScope('org')} onClick={() => onSelect({ scope: 'org' })} />
        {shown.map((p) => (
          <TreeNode
            key={p.id}
            icon={<FolderKanban />}
            label={p.name}
            count={sum(counts, (c) => c.scope === 'project' && c.projectId === p.id)}
            active={current && filters.projectId === p.id}
            onClick={() => onSelect({ scope: 'project', projectId: p.id })}
          />
        ))}
        {(allProjects || hidden > 0) && (
          <li>
            <SidebarMore hidden={hidden} expanded={allProjects} onToggle={toggleProjects} />
          </li>
        )}
        <TreeNode icon={<Lock />} label={tr('private')} count={scopeCount('user')} active={isScope('user')} onClick={() => onSelect({ scope: 'user' })} />
        <TreeNode icon={<Brain />} label={tr('agentMemory3')} count={scopeCount('agent')} active={isScope('agent')} onClick={() => onSelect({ scope: 'agent' })} />
      </ul>
      <FilterFold counts={counts} filters={filters} onSelect={onSelect} defaultOpen={filterOpen} />
    </nav>
  );
}

function FilterFold({ counts, filters, onSelect, defaultOpen }: { counts: TreeCount[]; filters: DocFilters; onSelect: (f: DocFilters) => void; defaultOpen: boolean }) {
  const tags = useTags().data ?? [];
  const typeCount = (type: KnowledgeDocType) => sum(counts, (c) => c.type === type && (!filters.scope || c.scope === filters.scope) && (!filters.projectId || c.projectId === filters.projectId));
  const types = DOC_TYPES.filter((type) => typeCount(type) > 0 || filters.type === type);
  if (types.length === 0 && tags.length === 0) return null;
  return (
    <PanelFold title={tr('filters')} summary={filterSummary(filters)} defaultOpen={defaultOpen}>
      <div className="space-y-2">
        {types.length > 0 && (
          <ul aria-label={tr('types')} className="space-y-0.5">
            {types.map((type) => (
              <TreeNode
                key={type}
                label={TYPE_SHORT[type]}
                count={typeCount(type)}
                pressed={filters.type === type}
                onClick={() => onSelect({ ...filters, type: filters.type === type ? undefined : type })}
              />
            ))}
          </ul>
        )}
        {tags.length > 0 && (
          <div role="group" aria-label={tr('tags')} className="flex flex-wrap gap-1 px-1">
            {tags.slice(0, 24).map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => onSelect({ ...filters, tag: filters.tag === t.tag ? undefined : t.tag })}
                aria-pressed={filters.tag === t.tag}
                className={cn(
                  'rounded-md px-1.5 py-0.5 text-xs transition-colors pointer-coarse:min-h-touch pointer-coarse:px-2.5',
                  filters.tag === t.tag ? 'bg-selected font-medium text-fg ring-1 ring-border-strong ring-inset' : 'bg-fill text-muted hover:bg-hover hover:text-fg',
                )}
              >
                #{t.tag} <span className="opacity-60">{t.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </PanelFold>
  );
}
