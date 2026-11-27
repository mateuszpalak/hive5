import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { BookOpen, Brain, Building2, ChevronRight, Code2, FolderKanban, Library, ListFilter, Lock, Plus, Search, Store } from 'lucide-react';
import type { KnowledgeDocType } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, ILLUSTRATIONS, Input, Spinner, cn } from '@/ui';
import { useCodeIndex, useCodeSearch, useDocs, useSearch, useTags, useTree } from './api';
import { CodeHitRow } from './code';
import { Highlight, KnowledgeHeader, ScopeBadge, TagList, TypeBadge, useSearchParams } from './components';
import { SCOPE_LABEL, TYPE_SHORT, timeAgo } from './labels';
import { MatchBadges, SearchModeNote, SearchModeSelect, parseMode } from './semantic';
import { DOC_TYPES, type DocFilters, type DocSummary, type ScopeKind, type SearchResponse, type TreeCount } from './types';

const SCOPES: ScopeKind[] = ['org', 'project', 'user', 'agent'];

function parseFilters(p: Record<string, string | undefined>): DocFilters {
  return {
    scope: SCOPES.includes(p['scope'] as ScopeKind) ? (p['scope'] as ScopeKind) : undefined,
    projectId: p['projectId'],
    type: (DOC_TYPES as readonly string[]).includes(p['type'] ?? '') ? (p['type'] as KnowledgeDocType) : undefined,
    tag: p['tag'],
    q: p['q'],
    mode: parseMode(p['mode']),
  };
}

function clean(f: DocFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;
}

/** /knowledge — tree by scope / project / type, list and hybrid (keywords + meaning) search. */
export function DocsPage() {
  const params = useSearchParams();
  const filters = useMemo(() => parseFilters(params), [params]);
  const navigate = useNavigate();
  const [query, setQuery] = useState(filters.q ?? '');
  const [treeOpen, setTreeOpen] = useState(false);

  const setFilters = (next: DocFilters, replace = false) => void navigate({ to: '/knowledge', search: clean(next) as never, replace });

  // debounce the search box into the URL
  useEffect(() => {
    if ((filters.q ?? '') === query) return;
    const h = setTimeout(() => setFilters({ ...filters, q: query.trim() ? query : undefined }, true), 250);
    return () => clearTimeout(h);
  }, [query]);
  useEffect(() => setQuery(filters.q ?? ''), [filters.q]);

  const searching = !!filters.q?.trim();
  const docs = useDocs(filters, !searching);
  const search = useSearch(filters, searching);
  const tree = useTree();

  const newDocSearch = clean({ scope: filters.scope === 'agent' ? undefined : filters.scope, projectId: filters.projectId, type: filters.type });

  const tree$ = <DocTree counts={tree.data ?? []} filters={filters} onSelect={(f) => { setFilters({ ...f, q: filters.q, mode: filters.mode }); setTreeOpen(false); }} />;

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader
        section="docs"
        description="Notatki, wymagania, decyzje i zasady — wspólne dla ludzi i agentów."
        actions={
          <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new', search: newDocSearch as never })}>
            Nowy dokument
          </Button>
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-r border-border bg-surface p-3 scrollbar-thin md:block">{tree$}</aside>
        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="sticky top-0 z-10 space-y-2 border-b border-border bg-bg/95 px-4 py-3 backdrop-blur sm:px-6">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
                <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj w wiedzy… (słowa albo pytanie, np. „jak wdrażamy na produkcję?”)" className="pl-8" aria-label="Szukaj w wiedzy" />
              </div>
              <SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} className="hidden sm:block" />
              <Button variant="outline" className="md:hidden" icon={<ListFilter className="size-4" />} onClick={() => setTreeOpen(true)} aria-label="Filtry" />
            </div>
            <ActiveFilters filters={filters} onChange={setFilters} />
          </div>
          <div className="px-4 py-3 sm:px-6">
            {searching ? (
              <>
                <SearchResults result={search.data} loading={search.isLoading} />
                <CodeTeaser q={filters.q ?? ''} mode={filters.mode} />
              </>
            ) : (
              <DocList docs={docs.data} loading={docs.isLoading} onTag={(tag) => setFilters({ ...filters, tag })} />
            )}
          </div>
        </section>
      </div>
      <Dialog open={treeOpen} onClose={() => setTreeOpen(false)} title="Filtruj dokumenty">
        <div className="mb-4">
          <SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} className="w-full" />
        </div>
        {tree$}
      </Dialog>
    </div>
  );
}

function ActiveFilters({ filters, onChange }: { filters: DocFilters; onChange: (f: DocFilters) => void }) {
  const { projects } = useSession();
  const chips: { key: keyof DocFilters; label: string }[] = [];
  if (filters.scope) chips.push({ key: 'scope', label: SCOPE_LABEL[filters.scope] });
  if (filters.projectId) chips.push({ key: 'projectId', label: projects.find((p) => p.id === filters.projectId)?.name ?? 'Projekt' });
  if (filters.type) chips.push({ key: 'type', label: TYPE_SHORT[filters.type] });
  if (filters.tag) chips.push({ key: 'tag', label: `#${filters.tag}` });
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={() => onChange({ ...filters, [c.key]: undefined, ...(c.key === 'scope' ? { projectId: undefined } : {}) })}
          className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 font-medium text-fg hover:brightness-95"
          aria-label={`Usuń filtr ${c.label}`}
        >
          {c.label} <span aria-hidden>×</span>
        </button>
      ))}
      <button type="button" className="px-1 text-muted hover:text-fg" onClick={() => onChange({ q: filters.q, mode: filters.mode })}>
        Wyczyść
      </button>
    </div>
  );
}

function DocList({ docs, loading, onTag }: { docs: DocSummary[] | undefined; loading: boolean; onTag: (tag: string) => void }) {
  const navigate = useNavigate();
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
  if (!docs || docs.length === 0) {
    return (
      <EmptyState
        icon={<Library />}
        illustration={ILLUSTRATIONS.hive}
        title="Brak dokumentów"
        description="Zapisuj tu notatki, PRD, decyzje techniczne i zasady. Agenci również mogą tu pisać i z tego korzystać."
        action={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new' })}>
            Utwórz pierwszy dokument
          </Button>
        }
      />
    );
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
      {docs.map((d) => (
        <li key={d.id}>
          <DocRow doc={d} snippet={<span className="line-clamp-2">{d.excerpt}</span>} onTag={onTag} />
        </li>
      ))}
    </ul>
  );
}

export function SearchResults({ result, loading }: { result: SearchResponse | undefined; loading: boolean }) {
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
  const hits = result?.hits ?? [];
  const note = result && <SearchModeNote mode={result.mode} fallback={result.fallback} />;
  if (hits.length === 0) {
    return (
      <>
        {result?.fallback && <p className="mb-2 text-xs">{note}</p>}
        <EmptyState icon={<Search />} title="Nic nie znaleziono" description="Spróbuj innych słów, zadaj pytanie innymi słowami albo usuń filtry." />
      </>
    );
  }
  return (
    <>
      <p className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <span>Wyniki: {hits.length}</span>
        {note}
      </p>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {hits.map((h) => (
          <li key={h.doc.id}>
            <DocRow
              doc={{ ...h.doc, excerpt: '', source: 'hive', authorName: '' }}
              snippet={<Highlight text={h.snippet} className="line-clamp-3" />}
              badges={<MatchBadges matchedBy={h.matchedBy} score={h.score} />}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

/** Below document hits: the best matches in indexed code, or a note that code is not searched. */
function CodeTeaser({ q, mode }: { q: string; mode: DocFilters['mode'] }) {
  const overview = useCodeIndex();
  const indexed = overview.data?.repos.some((r) => r.enabled && r.files > 0) ?? false;
  const code = useCodeSearch({ q, mode, limit: 3 }, indexed);
  if (!overview.data) return null;
  if (!indexed) {
    const connected = overview.data.repos.some((r) => r.source);
    if (!connected) return null;
    return (
      <p className="mt-4 flex items-center gap-2 text-xs text-muted">
        <Code2 className="size-3.5 shrink-0" />
        <span>
          Kod podłączonych repozytoriów nie jest przeszukiwany.{' '}
          <Link to="/knowledge/code" className="font-medium text-fg underline-offset-2 hover:underline">
            Sprawdź Wiedza → Kod
          </Link>
        </span>
      </p>
    );
  }
  const hits = code.data?.hits ?? [];
  if (code.isLoading || hits.length === 0) return null;
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
        <h2 className="text-xs font-semibold tracking-wide text-subtle uppercase">W kodzie</h2>
        <Link to="/knowledge/code" search={{ q, ...(mode ? { mode } : {}) } as never} className="text-xs font-medium text-muted hover:text-fg">
          Wszystkie wyniki w kodzie →
        </Link>
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {hits.map((h) => (
          <li key={h.id}>
            <CodeHitRow hit={h} query={q} compact />
          </li>
        ))}
      </ul>
    </section>
  );
}

function DocRow({ doc, snippet, onTag, badges }: { doc: DocSummary; snippet: ReactNode; onTag?: (tag: string) => void; badges?: ReactNode }) {
  return (
    <div className="group relative flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-surface-2">
      <div className="flex flex-wrap items-center gap-2">
        <Link to="/knowledge/doc/$docId" params={{ docId: doc.id } as never} className="min-w-0 font-medium after:absolute after:inset-0 hover:underline">
          <span className="line-clamp-1">{doc.title}</span>
        </Link>
        <TypeBadge type={doc.type} />
        <ScopeBadge scope={doc.scope} />
        {doc.source === 'marketplace' && (
          <Badge>
            <Store className="size-3" /> Marketplace
          </Badge>
        )}
        {badges}
      </div>
      {snippet && <div className="text-sm text-muted">{snippet}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
        {doc.authorName && <span>{doc.authorName}</span>}
        <span title={new Date(doc.updatedAt).toLocaleString('pl-PL')}>{timeAgo(doc.updatedAt)}</span>
        <span>v{doc.version}</span>
        {doc.tags.length > 0 && (
          <span className="relative z-[1]">
            <TagList tags={doc.tags} {...(onTag ? { onClick: onTag } : {})} />
          </span>
        )}
      </div>
    </div>
  );
}

// ---- tree ---------------------------------------------------------------------------------------

function sum(counts: TreeCount[], pred: (c: TreeCount) => boolean): number {
  return counts.reduce((acc, c) => (pred(c) ? acc + c.count : acc), 0);
}

function TreeNode({ icon, label, count, active, onClick, depth = 0, children }: { icon?: ReactNode; label: ReactNode; count?: number; active?: boolean; onClick: () => void; depth?: number; children?: ReactNode }) {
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

function DocTree({ counts, filters, onSelect }: { counts: TreeCount[]; filters: DocFilters; onSelect: (f: DocFilters) => void }) {
  const { projects } = useSession();
  const tags = useTags();

  const typeChildren = (base: DocFilters, pred: (c: TreeCount) => boolean, depth: number) =>
    DOC_TYPES.filter((t) => sum(counts, (c) => pred(c) && c.type === t) > 0).map((t) => (
      <TreeNode
        key={t}
        depth={depth}
        label={TYPE_SHORT[t]}
        count={sum(counts, (c) => pred(c) && c.type === t)}
        active={filters.type === t}
        onClick={() => onSelect({ ...base, type: t })}
      />
    ));

  const isScope = (s: ScopeKind) => filters.scope === s && !filters.projectId;
  const all = filters.scope === undefined && !filters.projectId && !filters.type && !filters.tag;

  return (
    <nav aria-label="Drzewo wiedzy" className="space-y-4">
      <ul className="space-y-0.5">
        <TreeNode icon={<BookOpen />} label="Wszystkie" count={sum(counts, () => true)} active={all} onClick={() => onSelect({})} />
        <TreeNode icon={<Building2 />} label="Organizacja" count={sum(counts, (c) => c.scope === 'org')} active={isScope('org') && !filters.type} onClick={() => onSelect({ scope: 'org' })}>
          {filters.scope === 'org' && typeChildren({ scope: 'org' }, (c) => c.scope === 'org', 1)}
        </TreeNode>
      </ul>
      <div>
        <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">Projekty</p>
        <ul className="space-y-0.5">
          {projects.length === 0 && <li className="px-2 text-xs text-subtle">Brak projektów</li>}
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
        <TreeNode icon={<Lock />} label="Prywatne" count={sum(counts, (c) => c.scope === 'user')} active={isScope('user') && !filters.type} onClick={() => onSelect({ scope: 'user' })}>
          {filters.scope === 'user' && typeChildren({ scope: 'user' }, (c) => c.scope === 'user', 1)}
        </TreeNode>
        <TreeNode icon={<Brain />} label="Pamięć agentów" count={sum(counts, (c) => c.scope === 'agent')} active={isScope('agent') && !filters.type} onClick={() => onSelect({ scope: 'agent' })}>
          {filters.scope === 'agent' && typeChildren({ scope: 'agent' }, (c) => c.scope === 'agent', 1)}
        </TreeNode>
      </ul>
      {!filters.scope && (
        <div>
          <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">Typy</p>
          <ul className="space-y-0.5">{typeChildren({}, () => true, 0)}</ul>
        </div>
      )}
      {(tags.data?.length ?? 0) > 0 && (
        <div>
          <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-subtle uppercase">Tagi</p>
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
