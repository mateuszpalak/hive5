import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import type { KnowledgeDocType, KnowledgeScope } from '@hive/contracts';
import { Code2, Library, ListFilter, Plus, Search } from 'lucide-react';
import { formatDateTime, usePanelCollapsed, useSession } from '@/shell';
import { Button, cn, Dialog, EmptyState, ListEmpty, ListGroup, ListRow, SectionToolbar, Spinner } from '@/ui';
import { useCodeIndex, useCodeSearch, useDocs, useSearch, useTree } from './api';
import { CodeHitRow } from './code';
import { Highlight, KNOWLEDGE_WIDTH, KnowledgeHeader, useScopeLabel, useSearchParams } from './components';
import { SCOPE_LABEL, TYPE_ICON, TYPE_LABEL, TYPE_SHORT, timeAgo } from './labels';
import { MatchBadges, SearchModeNote } from './semantic';
import { clean, DocTree, parseFilters } from './tree';
import type { DocFilters, DocSummary, SearchResponse } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

export function DocsPage() {
  const params = useSearchParams();
  const filters = useMemo(() => parseFilters(params), [params]);
  const navigate = useNavigate();
  const [query, setQuery] = useState(filters.q ?? '');
  const [treeOpen, setTreeOpen] = useState(false);
  const [panelCollapsed] = usePanelCollapsed();

  const setFilters = (next: DocFilters, replace = false) => void navigate({ to: '/knowledge', search: clean(next) as never, replace });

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
      filterOpen
      onSelect={(f) => {
        setFilters({ ...f, q: filters.q });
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
        search={{ value: query, onChange: setQuery, placeholder: t('searchKnowledgePlaceholder'), label: t('searchKnowledge'), hint: t('searchKnowledgeWordsOrA'), className: 'sm:max-w-none' }}
        actions={
          <Button variant="outline" size="icon" className={cn(!panelCollapsed && 'md:hidden')} icon={<ListFilter className="size-4" />} onClick={() => setTreeOpen(true)} aria-label={t('filters')} />
        }
        below={<ActiveFilters filters={filters} onChange={setFilters} />}
      />
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1">
        <section className="min-w-0 flex-1 overflow-y-auto">
          <div className="px-4 py-3 sm:px-6">
            {searching ? (
              <>
                <SearchResults result={search.data} loading={search.isLoading} />
                <CodeTeaser q={filters.q ?? ''} />
              </>
            ) : (
              <DocList docs={docs.data} loading={docs.isLoading} filtered={!!(filters.scope || filters.projectId || filters.type || filters.tag)} onClear={() => setFilters({})} />
            )}
          </div>
        </section>
      </div>
      <Dialog open={treeOpen} onClose={() => setTreeOpen(false)} title={t('filterDocuments')}>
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
          className="inline-flex h-control-sm items-center gap-1 rounded-full border border-border-strong bg-selected px-2.5 font-medium text-fg transition-colors hover:bg-hover"
          aria-label={t('removeTheFilter', { label: c.label })}
        >
          {c.label} <span aria-hidden>×</span>
        </button>
      ))}
      <button type="button" className="px-1 text-muted hover:text-fg" onClick={() => onChange({ q: filters.q })}>
        {t('clear')}
      </button>
    </div>
  );
}

function DocList({ docs, loading, filtered, onClear }: { docs: DocSummary[] | undefined; loading: boolean; filtered: boolean; onClear: () => void }) {
  const scopeLabel = useMixedScopeLabel(docs ?? []);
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
    return (
      <EmptyState
        icon={<Library />}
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
        <DocRow key={d.id} doc={d} scope={scopeLabel(d.scope)} />
      ))}
    </ListGroup>
  );
}

export function SearchResults({ result, loading }: { result: SearchResponse | undefined; loading: boolean }) {
  const hits = result?.hits ?? [];
  const scopeLabel = useMixedScopeLabel(hits.map((h) => h.doc));
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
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
          <DocRow
            key={h.doc.id}
            doc={{ ...h.doc, excerpt: '', source: 'hive', authorName: '' }}
            scope={scopeLabel(h.doc.scope)}
            snippet={<Highlight text={h.snippet} className="line-clamp-2 whitespace-normal" />}
            badges={<MatchBadges matchedBy={h.matchedBy} score={h.score} />}
          />
        ))}
      </ListGroup>
    </>
  );
}

function CodeTeaser({ q }: { q: string }) {
  const overview = useCodeIndex();
  const indexed = overview.data?.repos.some((r) => r.enabled && r.files > 0) ?? false;
  const code = useCodeSearch({ q, limit: 3 }, indexed);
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
    <ListGroup
      className="mt-6"
      aria-label={t('inTheCode')}
      label={t('inTheCode')}
      actions={
        <Link to="/knowledge/code" search={{ q } as never} className="text-xs font-medium text-muted hover:text-fg">
          {t('allResultsInTheCode')}
        </Link>
      }
    >
      {hits.map((h) => (
        <li key={h.id}>
          <CodeHitRow hit={h} query={q} compact />
        </li>
      ))}
    </ListGroup>
  );
}

function TypeMark({ type }: { type: KnowledgeDocType }) {
  const Icon = TYPE_ICON[type];
  return (
    <span role="img" aria-label={TYPE_LABEL[type]} title={TYPE_LABEL[type]} className="text-subtle">
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

function useMixedScopeLabel(docs: readonly Pick<DocSummary, 'scope'>[]): (scope: KnowledgeScope) => string {
  const label = useScopeLabel();
  const mixed = new Set(docs.map((d) => label(d.scope))).size > 1;
  return (scope) => (mixed ? label(scope) : '');
}

export function DocRow({ doc, scope, snippet, badges }: { doc: DocSummary; scope: string; snippet?: ReactNode; badges?: ReactNode }) {
  const origin = [scope, doc.source === 'marketplace' && 'Marketplace', doc.authorName].filter(Boolean).join(' · ');
  return (
    <ListRow
      to="/knowledge/doc/$docId"
      params={{ docId: doc.id }}
      leading={<TypeMark type={doc.type} />}
      title={doc.title}
      titleExtra={badges}
      description={snippet ?? doc.excerpt}
      meta={
        <>
          {origin && <span className="max-w-64 truncate max-sm:hidden">{origin}</span>}
          <span className="whitespace-nowrap" title={formatDateTime(doc.updatedAt)}>
            {timeAgo(doc.updatedAt)}
          </span>
        </>
      }
    />
  );
}
