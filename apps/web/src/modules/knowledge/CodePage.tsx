import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Code2, ExternalLink, Search } from 'lucide-react';
import { Collapse, Dialog, ListEmpty, SearchField, Select, Spinner, cn } from '@/ui';
import { useCodeFile, useCodeIndex, useCodeSearch } from './api';
import { CodeLines, CoverageList } from './code';
import { CodeHitCard } from './CodeHitCard';
import { CodeRepos } from './CodeRepos';
import { useSearchParams } from './components';
import { SearchModeNote, SearchModeSelect, parseMode } from './semantic';
import { KnowledgeTabPage } from './TabPage';
import type { CodeIndexOverview, CodeSearchHit, SearchMode } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

interface CodeParams {
  q?: string | undefined;
  projectId?: string | undefined;
  repoId?: string | undefined;
  mode?: SearchMode | undefined;
}

const clean = (p: CodeParams) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;

export function CodePage() {
  const params = useSearchParams();
  const filters = useMemo<CodeParams>(() => ({ q: params['q'], projectId: params['projectId'], repoId: params['repoId'], mode: parseMode(params['mode']) }), [params]);
  const navigate = useNavigate();
  const [query, setQuery] = useState(filters.q ?? '');
  const [open, setOpen] = useState<CodeSearchHit | null>(null);
  const setFilters = (next: CodeParams, replace = false) => void navigate({ to: '/knowledge/code', search: clean(next) as never, replace });

  useEffect(() => {
    if ((filters.q ?? '') === query) return;
    const h = setTimeout(() => setFilters({ ...filters, q: query.trim() ? query : undefined }, true), 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only typing debounces into the URL; the URL echo is handled by the next effect
  }, [query]);
  useEffect(() => setQuery(filters.q ?? ''), [filters.q]);

  const overview = useCodeIndex();
  const searching = !!filters.q?.trim();
  const search = useCodeSearch(filters, searching);
  const indexedRepos = overview.data?.repos.filter((r) => r.enabled && r.files > 0) ?? [];
  const indexedProjects = [...new Map(indexedRepos.map((r) => [r.projectId, r.projectName])).entries()];
  const repoChoices = indexedRepos.filter((r) => r.repoId && (!filters.projectId || r.projectId === filters.projectId));

  return (
    <KnowledgeTabPage section="code" title={t('section.code')} description={t('codeFromTheRepositoriesConnected')}>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          className="flex-1 basis-full sm:basis-64"
          value={query}
          onChange={setQuery}
          placeholder={t('searchCodePlaceholder')}
          label={t('searchTheCode')}
          hint={t('searchTheCodeAFunction')}
          disabled={indexedRepos.length === 0 && !searching}
        />
        <Select
          value={filters.projectId ?? ''}
          onChange={(e) => setFilters({ ...filters, projectId: e.target.value || undefined, repoId: undefined }, true)}
          aria-label={t('project')}
          data-filter-active={!!filters.projectId || undefined}
          className="w-auto max-w-48"
        >
          <option value="">{t('allProjects')}</option>
          {indexedProjects.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        {(repoChoices.length > 1 || filters.repoId) && (
          <Select
            value={filters.repoId ?? ''}
            onChange={(e) => setFilters({ ...filters, repoId: e.target.value || undefined }, true)}
            aria-label={t('repository')}
            data-filter-active={!!filters.repoId || undefined}
            className="w-auto max-w-56"
          >
            <option value="">{t('allRepositories')}</option>
            {repoChoices.map((r) => (
              <option key={r.repoId} value={r.repoId}>
                {filters.projectId ? r.repoName : `${r.projectName} / ${r.repoName}`}
              </option>
            ))}
          </Select>
        )}
        <SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} />
      </div>
      <div className="flex flex-col items-start gap-5 lg:flex-row">
        <section aria-label={searching ? t('results', { length: search.data?.hits.length ?? 0 }) : t('whatTheKnowledgeSearchCovers')} className="flex w-full min-w-0 flex-1 flex-col gap-2.5">
          {searching ? (
            <CodeResults loading={search.isLoading} result={search.data} query={filters.q ?? ''} onOpen={setOpen} />
          ) : overview.isLoading || !overview.data ? (
            <Spinner className="mx-auto my-10 size-5" />
          ) : (
            <>
              {indexedRepos.length === 0 && <NothingIndexed overview={overview.data} />}
              <div className="overflow-hidden rounded-lg border border-line-strong">
                <h2 className="border-b border-line bg-panel px-3 py-2 text-sm font-semibold text-ink">{t('whatTheKnowledgeSearchCovers')}</h2>
                <CoverageList overview={overview.data} className="divide-line px-3" />
              </div>
              <Limits overview={overview.data} />
            </>
          )}
        </section>
        <CodeRepos overview={overview.data} />
      </div>
      <FileDialog hit={open} onClose={() => setOpen(null)} />
    </KnowledgeTabPage>
  );
}

function NothingIndexed({ overview }: { overview: CodeIndexOverview }) {
  const withRepo = overview.repos.filter((r) => r.source).length;
  const description = !overview.available
    ? overview.unavailableReason
      ? t('indexingOffReason', { reason: overview.unavailableReason })
      : t('indexingOff')
    : withRepo === 0
      ? t('noProjectHasAConnected')
      : overview.canManage
        ? t('turnOnCodeIndexingFor')
        : t('theConnectedRepositoriesAreNot');
  return (
    <ListEmpty title={t('theCodeIsNotSearched')} icon={<Code2 />}>
      {description}
    </ListEmpty>
  );
}

function Limits({ overview }: { overview: CodeIndexOverview }) {
  const [open, setOpen] = useState(false);
  if (!overview.available) return null;
  const { limits } = overview;
  return (
    <section>
      <button
        type="button"
        className="flex items-center gap-1.5 rounded-sm text-sm text-muted transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <ChevronRight className={cn('size-3.5 transition-transform duration-(--motion-layout) motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        {t('howIndexingWorks')}
      </button>
      <Collapse open={open}>
        <div className="mt-2 space-y-1.5 text-small text-muted">
          <p>{t('theServerFetchesOnlyThe', { maxFileKb: limits.maxFileKb, maxFiles: limits.maxFiles, maxTotalMb: limits.maxTotalMb })}</p>
          <p>
            {overview.intervalMinutes > 0 ? t('commitsEvery', { minutes: overview.intervalMinutes }) : t('commitsOnDemand')}{' '}
            {overview.semantic ? t('semanticVectorsAreComputedBy') : t('semanticSearchIsOffThe')}
          </p>
          <p>{t('everyMemberAndEveryAgent')}</p>
        </div>
      </Collapse>
    </section>
  );
}

function CodeResults({ loading, result, query, onOpen }: { loading: boolean; result: ReturnType<typeof useCodeSearch>['data']; query: string; onOpen: (hit: CodeSearchHit) => void }) {
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
  const hits = result?.hits ?? [];
  if (hits.length === 0) {
    return (
      <>
        {result?.fallback && <p className="text-xs">{<SearchModeNote mode={result.mode} fallback={result.fallback} />}</p>}
        <ListEmpty icon={<Search />}>{t('nothingFoundInTheCodeTry')}</ListEmpty>
      </>
    );
  }
  return (
    <>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-small text-muted">
        <span>{t('results', { length: hits.length })}</span>
        {result && <SearchModeNote mode={result.mode} fallback={result.fallback} />}
      </p>
      {hits.map((h) => (
        <CodeHitCard key={h.id} hit={h} query={query} onOpen={onOpen} />
      ))}
    </>
  );
}

function FileDialog({ hit, onClose }: { hit: CodeSearchHit | null; onClose: () => void }) {
  const file = useCodeFile(hit?.projectId ?? null, hit?.path ?? null, hit?.repoId ?? null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!box || !hit || !file.data) return;
    box.querySelector(`[data-line="${hit.startLine}"]`)?.scrollIntoView({ block: 'center' });
  }, [box, hit, file.data]);
  return (
    <Dialog open={!!hit} onClose={onClose} title={hit?.path ?? ''} size="xl">
      {file.isLoading ? (
        <Spinner className="mx-auto my-10 size-5" />
      ) : file.data ? (
        <div className="space-y-2" ref={setBox}>
          <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
            <span>
              {hit?.repoName ? `${hit.projectName} / ${hit.repoName}` : hit?.projectName} · {t('lines', { start: file.data.startLine, end: file.data.endLine, total: file.data.totalLines })} · commit{' '}
              <span className="font-mono">{file.data.commit.slice(0, 7)}</span>
            </span>
            {file.data.url && (
              <a href={file.data.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
                {t('openOnGithub')} <ExternalLink className="size-3" />
              </a>
            )}
          </p>
          <CodeLines text={file.data.content} startLine={file.data.startLine} focus={hit ? { from: hit.startLine, to: hit.endLine } : undefined} className="max-h-[65vh] overflow-y-auto" />
        </div>
      ) : (
        <p className="text-sm text-muted">{t('couldNotLoadTheFile')}</p>
      )}
    </Dialog>
  );
}
