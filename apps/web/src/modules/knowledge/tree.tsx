import type { ReactNode } from 'react';
import { BookOpen, Brain, Building2, ChevronRight, FolderKanban, Lock } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import { useSession } from '@/shell';
import { cn } from '@/ui';
import { useTags } from './api';
import { TYPE_SHORT } from './labels';
import { parseMode } from './semantic';
import { DOC_TYPES, type DocFilters, type ScopeKind, type TreeCount } from './types';
import { knowledgeMessages } from './messages';

const { t: tr } = knowledgeMessages;

const SCOPES: ScopeKind[] = ['org', 'project', 'user', 'agent'];

/** Filters of the docs list from the /knowledge search params. */
export function parseFilters(p: Record<string, string | undefined>): DocFilters {
  return {
    scope: SCOPES.includes(p['scope'] as ScopeKind) ? (p['scope'] as ScopeKind) : undefined,
    projectId: p['projectId'],
    type: (DOC_TYPES as readonly string[]).includes(p['type'] ?? '') ? (p['type'] as KnowledgeDocType) : undefined,
    tag: p['tag'],
    q: p['q'],
    mode: parseMode(p['mode']),
  };
}

export function clean(f: DocFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;
}

// ---- tree ---------------------------------------------------------------------------------------

function sum(counts: TreeCount[], pred: (c: TreeCount) => boolean): number {
  return counts.reduce((acc, c) => (pred(c) ? acc + c.count : acc), 0);
}

function TreeNode({
  icon,
  label,
  count,
  active,
  onClick,
  depth = 0,
  children,
}: {
  icon?: ReactNode;
  label: ReactNode;
  count?: number;
  active?: boolean;
  onClick: () => void;
  depth?: number;
  children?: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        style={{ paddingLeft: 8 + depth * 14 }}
        className={cn(
          'flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-sm transition-colors [&_svg]:size-4',
          active ? 'bg-accent-soft font-medium text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg',
        )}
      >
        {icon && <span className="shrink-0">{icon}</span>}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count !== undefined && count > 0 && <span className="text-xs text-subtle tabular-nums">{count}</span>}
      </button>
      {children && <ul className="mt-0.5 space-y-0.5">{children}</ul>}
    </li>
  );
}

/** Scope / project / type / tag tree of the docs (Knowledge section sidebar; the "Filters" dialog when it's hidden). */
export function DocTree({ counts, filters, onSelect, idle }: { counts: TreeCount[]; filters: DocFilters; onSelect: (f: DocFilters) => void; idle?: boolean }) {
  const { projects } = useSession();
  const tags = useTags();

  const typeChildren = (base: DocFilters, pred: (c: TreeCount) => boolean, depth: number) =>
    DOC_TYPES.filter((t) => sum(counts, (c) => pred(c) && c.type === t) > 0).map((t) => (
      <TreeNode key={t} depth={depth} label={TYPE_SHORT[t]} count={sum(counts, (c) => pred(c) && c.type === t)} active={filters.type === t} onClick={() => onSelect({ ...base, type: t })} />
    ));

  const isScope = (s: ScopeKind) => filters.scope === s && !filters.projectId;
  // idle: shown outside the docs list (e.g. on /knowledge/code) — nothing is the current filter
  const all = !idle && filters.scope === undefined && !filters.projectId && !filters.type && !filters.tag;

  return (
    <nav aria-label={tr('knowledgeTree')} className="space-y-4">
      <ul className="space-y-0.5">
        <TreeNode icon={<BookOpen />} label={tr('all')} count={sum(counts, () => true)} active={all} onClick={() => onSelect({})} />
        <TreeNode icon={<Building2 />} label={tr('organization')} count={sum(counts, (c) => c.scope === 'org')} active={isScope('org') && !filters.type} onClick={() => onSelect({ scope: 'org' })}>
          {filters.scope === 'org' && typeChildren({ scope: 'org' }, (c) => c.scope === 'org', 1)}
        </TreeNode>
      </ul>
      <div>
        <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">{tr('projects')}</p>
        <ul className="space-y-0.5">
          {projects.length === 0 && <li className="px-2 text-xs text-subtle">{tr('noProjects')}</li>}
          {projects.map((p) => {
            const pred = (c: TreeCount) => c.scope === 'project' && c.projectId === p.id;
            const selected = filters.projectId === p.id;
            return (
              <TreeNode
                key={p.id}
                icon={selected ? <ChevronRight className="rotate-90" /> : <FolderKanban />}
                label={p.name}
                count={sum(counts, pred)}
                active={selected && !filters.type}
                onClick={() => onSelect({ scope: 'project', projectId: p.id })}
              >
                {selected && typeChildren({ scope: 'project', projectId: p.id }, pred, 1)}
              </TreeNode>
            );
          })}
        </ul>
      </div>
      <ul className="space-y-0.5">
        <TreeNode icon={<Lock />} label={tr('private')} count={sum(counts, (c) => c.scope === 'user')} active={isScope('user') && !filters.type} onClick={() => onSelect({ scope: 'user' })}>
          {filters.scope === 'user' && typeChildren({ scope: 'user' }, (c) => c.scope === 'user', 1)}
        </TreeNode>
        <TreeNode icon={<Brain />} label={tr('agentMemory3')} count={sum(counts, (c) => c.scope === 'agent')} active={isScope('agent') && !filters.type} onClick={() => onSelect({ scope: 'agent' })}>
          {filters.scope === 'agent' && typeChildren({ scope: 'agent' }, (c) => c.scope === 'agent', 1)}
        </TreeNode>
      </ul>
      {!filters.scope && (
        <div>
          <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">{tr('types')}</p>
          <ul className="space-y-0.5">{typeChildren({}, () => true, 0)}</ul>
        </div>
      )}
      {(tags.data?.length ?? 0) > 0 && (
        <div>
          <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">{tr('tags')}</p>
          <div className="flex flex-wrap gap-1 px-1">
            {tags.data!.slice(0, 24).map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => onSelect({ ...filters, tag: filters.tag === t.tag ? undefined : t.tag })}
                className={cn('rounded-md px-1.5 py-0.5 text-xs transition-colors', filters.tag === t.tag ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-muted hover:text-fg')}
              >
                #{t.tag} <span className="opacity-60">{t.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </nav>
  );
}
