import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Code2, Library, ListFilter, Plus, Search, Store } from 'lucide-react';
import { useSectionSidebarOpen, useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, ILLUSTRATIONS, Input, Spinner, cn } from '@/ui';
import { useCodeIndex, useCodeSearch, useDocs, useSearch, useTree } from './api';
import { CodeHitRow } from './code';
import { Highlight, KnowledgeHeader, ScopeBadge, TagList, TypeBadge, useSearchParams } from './components';
import { SCOPE_LABEL, TYPE_SHORT, timeAgo } from './labels';
import { MatchBadges, SearchModeNote, SearchModeSelect } from './semantic';
import { clean, DocTree, parseFilters } from './tree';
import type { DocFilters, DocSummary, SearchResponse } from './types';

/** /knowledge — tree by scope / project / type, list and hybrid (keywords + meaning) search. */
export function DocsPage() {
  const params = useSearchParams();
  const filters = useMemo(() => parseFilters(params), [params]);
  const navigate = useNavigate();
  const [query, setQuery] = useState(filters.q ?? '');
  const [treeOpen, setTreeOpen] = useState(false);
  const treeInSidebar = useSectionSidebarOpen();

  const setFilters = (next: DocFilters, replace = false) => void navigate({ to: '/knowledge', search: clean(next) as never, replace });

  // debounce the search box into the URL
  useEffect(() => {
    if ((filters.q ?? '') === query) return;
    const h = setTimeout(() => setFilters({ ...filters, q: query.trim() ? query : undefined }, true), 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only typing debounces into the URL; the URL echo is handled by the next effect
  }, [query]);
  useEffect(() => setQuery(filters.q ?? ''), [filters.q]);

  const searching = !!filters.q?.trim();
  const docs = useDocs(filters, !searching);
  const search = useSearch(filters, searching);
  const tree = useTree();

  const newDocSearch = clean({ scope: filters.scope === 'agent' ? undefined : filters.scope, projectId: filters.projectId, type: filters.type });

  const tree$ = (
    <DocTree
      counts={tree.data ?? []}
      filters={filters}
      onSelect={(f) => {
        setFilters({ ...f, q: filters.q, mode: filters.mode });
        setTreeOpen(false);
      }}
    />
  );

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
        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="sticky top-0 z-10 space-y-2 border-b border-border bg-bg/95 px-4 py-3 backdrop-blur sm:px-6">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Szukaj w wiedzy… (słowa albo pytanie, np. „jak wdrażamy na produkcję?”)"
                  className="pl-8"
                  aria-label="Szukaj w wiedzy"
                />
              </div>
              <SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} className="hidden sm:block" />
              {/* desktop: the tree lives in the Knowledge section sidebar: this button stands in while it's hidden */}
              <Button variant="outline" className={cn(treeInSidebar && 'md:hidden')} icon={<ListFilter className="size-4" />} onClick={() => setTreeOpen(true)} aria-label="Filtry" />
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
