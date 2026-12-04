import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { Code2, Library, ListFilter, Plus, Search, Store } from 'lucide-react';
import { formatDateTime, useSession } from '@/shell';
import { Badge, Button, Dialog, EmptyState, ILLUSTRATIONS, ListEmpty, ListGroup, SectionToolbar, Spinner } from '@/ui';
import { useCodeIndex, useCodeSearch, useDocs, useSearch, useTree } from './api';
import { CodeHitRow } from './code';
import { Highlight, KNOWLEDGE_WIDTH, KnowledgeHeader, ScopeBadge, TagList, TypeBadge, useSearchParams } from './components';
import { SCOPE_LABEL, TYPE_SHORT, timeAgo } from './labels';
import { MatchBadges, SearchModeNote, SearchModeSelect } from './semantic';
import { clean, DocTree, parseFilters } from './tree';
import type { DocFilters, DocSummary, SearchResponse } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

/** /knowledge: tree by scope / project / type, list and hybrid (keywords + meaning) search. */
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
        description={t('notesRequirementsDecisionsAndRules')}
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new', search: newDocSearch as never })}>
            {t('newDocument')}
          </Button>
        }
      />
      <SectionToolbar
        width={KNOWLEDGE_WIDTH}
        search={{ value: query, onChange: setQuery, placeholder: t('searchKnowledgePlaceholder'), label: t('searchKnowledge'), hint: t('searchKnowledgeWordsOrA') }}
        filters={<SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} className="hidden sm:block" />}
        actions={<Button variant="outline" size="icon" className="lg:hidden" icon={<ListFilter className="size-4" />} onClick={() => setTreeOpen(true)} aria-label={t('filters')} />}
        below={<ActiveFilters filters={filters} onChange={setFilters} />}
      />
      <div className="flex min-h-0 flex-1">
        {/* wide screens: the tree (scope / project / type / tags) is a pane of the screen (D59); narrower ones open it from "Filters" */}
        <aside aria-label={t('filterDocuments')} className="hidden w-64 shrink-0 overflow-y-auto border-r border-border bg-surface px-2 py-3 lg:block">
          {tree$}
        </aside>
        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="px-4 py-3 sm:px-6">
            {searching ? (
              <>
                <SearchResults result={search.data} loading={search.isLoading} />
                <CodeTeaser q={filters.q ?? ''} mode={filters.mode} />
              </>
            ) : (
              <DocList
                docs={docs.data}
                loading={docs.isLoading}
                filtered={!!(filters.scope || filters.projectId || filters.type || filters.tag)}
                onClear={() => setFilters({ mode: filters.mode })}
                onTag={(tag) => setFilters({ ...filters, tag })}
              />
            )}
          </div>
        </section>
      </div>
      <Dialog open={treeOpen} onClose={() => setTreeOpen(false)} title={t('filterDocuments')}>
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
  if (filters.projectId) chips.push({ key: 'projectId', label: projects.find((p) => p.id === filters.projectId)?.name ?? t('project') });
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
          aria-label={t('removeTheFilter', { label: c.label })}
        >
          {c.label} <span aria-hidden>×</span>
        </button>
      ))}
      <button type="button" className="px-1 text-muted hover:text-fg" onClick={() => onChange({ q: filters.q, mode: filters.mode })}>
        {t('clear')}
      </button>
    </div>
  );
}

function DocList({ docs, loading, filtered, onClear, onTag }: { docs: DocSummary[] | undefined; loading: boolean; filtered: boolean; onClear: () => void; onTag: (tag: string) => void }) {
  const navigate = useNavigate();
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
  if ((!docs || docs.length === 0) && filtered) {
    return (
      <ListEmpty
        action={
          <Button variant="outline" onClick={onClear}>
            {t('clear')}
          </Button>
        }
      >
        {t('noDocumentsMatch')}
      </ListEmpty>
    );
  }
  if (!docs || docs.length === 0) {
    // the first document of the org: a brand moment (D68 / D69)
    return (
      <EmptyState
        icon={<Library />}
        illustration={ILLUSTRATIONS.hive}
        title={t('noDocuments')}
        description={t('keepNotesPrdsTechnicalDecisions')}
        action={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/knowledge/new' })}>
            {t('createTheFirstDocument')}
          </Button>
        }
      />
    );
  }
  return (
    <ListGroup aria-label={t('knowledge')}>
      {docs.map((d) => (
        <li key={d.id}>
          <DocRow doc={d} snippet={<span className="line-clamp-2">{d.excerpt}</span>} onTag={onTag} />
        </li>
      ))}
    </ListGroup>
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
        <ListEmpty icon={<Search />}>{t('nothingFoundTryOther')}</ListEmpty>
      </>
    );
  }
  return (
    <>
      <p className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <span>{t('results', { length: hits.length })}</span>
        {note}
      </p>
      <ListGroup aria-label={t('results', { length: hits.length })}>
        {hits.map((h) => (
          <li key={h.doc.id}>
            <DocRow
              doc={{ ...h.doc, excerpt: '', source: 'hive', authorName: '' }}
              snippet={<Highlight text={h.snippet} className="line-clamp-3" />}
              badges={<MatchBadges matchedBy={h.matchedBy} score={h.score} />}
            />
          </li>
        ))}
      </ListGroup>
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
          {t('theCodeOfConnectedRepositories')}{' '}
          <Link to="/knowledge/code" className="font-medium text-fg underline-offset-2 hover:underline">
            {t('checkKnowledgeCode')}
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
        <h2 className="text-xs font-semibold tracking-wide text-subtle uppercase">{t('inTheCode')}</h2>
        <Link to="/knowledge/code" search={{ q, ...(mode ? { mode } : {}) } as never} className="text-xs font-medium text-muted hover:text-fg">
          {t('allResultsInTheCode')}
        </Link>
      </div>
      <ListGroup aria-label={t('inTheCode')}>
        {hits.map((h) => (
          <li key={h.id}>
            <CodeHitRow hit={h} query={q} compact />
          </li>
        ))}
      </ListGroup>
    </section>
  );
}

function DocRow({ doc, snippet, onTag, badges }: { doc: DocSummary; snippet: ReactNode; onTag?: (tag: string) => void; badges?: ReactNode }) {
  return (
    <div className="group relative flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-hover">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/knowledge/doc/$docId"
          params={{ docId: doc.id } as never}
          className="min-w-0 font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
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
        <span title={formatDateTime(doc.updatedAt)}>{timeAgo(doc.updatedAt)}</span>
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
