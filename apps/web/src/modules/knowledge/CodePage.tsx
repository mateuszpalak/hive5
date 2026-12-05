import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, Code2, ExternalLink, FolderKanban, GitBranch, RefreshCw, Search, Settings, Sparkles, Star } from 'lucide-react';
import { compareText } from '@/shell';
import { Badge, Button, Dialog, ListEmpty, ListGroup, SectionToolbar, Select, Spinner, Switch, toast } from '@/ui';
import { codeRepoKey, useCodeFile, useCodeIndex, useCodeMutations, useCodeSearch } from './api';
import { CodeHitRow, CodeLines, CodeStatusBadge, CoverageList, embeddedProgress, formatBytes, repoSentence, skippedSummary } from './code';
import { KNOWLEDGE_CONTENT, KNOWLEDGE_WIDTH, KnowledgeHeader, SectionTitle, useSearchParams } from './components';
import { timeAgo } from './labels';
import { SearchModeNote, SearchModeSelect, parseMode } from './semantic';
import type { CodeIndexOverview, CodeRepoInfo, CodeSearchHit, SearchMode } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

interface CodeParams {
  q?: string | undefined;
  projectId?: string | undefined;
  /** PLQ-454: only this repository */
  repoId?: string | undefined;
  mode?: SearchMode | undefined;
}

const clean = (p: CodeParams) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;

/** /knowledge/code: search the indexed code of project repositories + index status per repository. */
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
  // one entry per project in the project filter (several repositories of a project are one project)
  const indexedProjects = [...new Map(indexedRepos.map((r) => [r.projectId, r.projectName])).entries()];
  // the repository filter: only when the shown projects have more than one indexed repository
  const repoChoices = indexedRepos.filter((r) => r.repoId && (!filters.projectId || r.projectId === filters.projectId));

  return (
    <div className="flex h-full flex-col">
      <KnowledgeHeader section="code" description={t('codeFromTheRepositoriesConnected')} />
      <SectionToolbar
        width={KNOWLEDGE_WIDTH}
        search={{
          value: query,
          onChange: setQuery,
          placeholder: t('searchCodePlaceholder'),
          label: t('searchTheCode'),
          hint: t('searchTheCodeAFunction'),
          disabled: indexedRepos.length === 0 && !searching,
        }}
        filters={
          <>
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
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={KNOWLEDGE_CONTENT}>
          <div className="max-w-5xl space-y-8">
            {searching ? (
              <CodeResults loading={search.isLoading} result={search.data} query={filters.q ?? ''} onOpen={setOpen} />
            ) : overview.isLoading || !overview.data ? (
              <Spinner className="mx-auto my-10 size-5" />
            ) : (
              <>
                {indexedRepos.length === 0 && <NothingIndexed overview={overview.data} />}
                <Repositories overview={overview.data} />
                <section>
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <SectionTitle className="pb-0">{t('whatTheKnowledgeSearchCovers')}</SectionTitle>
                    {/* PLQ-598: back to Settings → Knowledge, which links here for the per-repository switch */}
                    <Link to="/settings" search={{ tab: 'knowledge-search' } as never} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
                      <Sparkles className="size-3.5" aria-hidden /> {t('knowledgeSearchSettings')}
                    </Link>
                  </div>
                  <div className="rounded-xl bg-fill px-4">
                    <CoverageList overview={overview.data} className="divide-border-faint" />
                  </div>
                </section>
                <Limits overview={overview.data} />
              </>
            )}
          </div>
        </div>
      </div>
      <FileDialog hit={open} onClose={() => setOpen(null)} />
    </div>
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
    <ListEmpty icon={<Code2 />}>
      <span className="block font-medium text-fg">{t('theCodeIsNotSearched')}</span>
      {description}
    </ListEmpty>
  );
}

function Repositories({ overview }: { overview: CodeIndexOverview }) {
  // PLQ-454: rows are repositories, grouped by project; older servers send one row per project
  const groups = new Map<string, { name: string; repos: CodeRepoInfo[] }>();
  for (const p of overview.projects ?? []) groups.set(p.id, { name: p.name, repos: [] });
  for (const r of overview.repos) {
    const g = groups.get(r.projectId) ?? { name: r.projectName, repos: [] };
    g.repos.push(r);
    groups.set(r.projectId, g);
  }
  if (groups.size === 0) return null;
  const sorted = [...groups.entries()].sort(([, a], [, b]) => Number(b.repos.some((r) => r.source)) - Number(a.repos.some((r) => r.source)) || compareText(a.name, b.name));
  const perRepo = overview.repos.some((r) => r.repoId) || !!overview.projects;
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <SectionTitle className="pb-0">{t('projectRepositories')}</SectionTitle>
        {overview.canManage && (
          <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
            <Settings className="size-3.5" /> {t('connectARepositoryInSettings')}
          </Link>
        )}
      </div>
      {perRepo ? (
        <div className="space-y-4">
          {sorted.map(([projectId, g]) => (
            <ListGroup
              key={projectId}
              label={
                <span className="inline-flex items-center gap-1.5">
                  <FolderKanban className="size-3.5" aria-hidden /> {g.name}
                  {g.repos.length > 1 && <span className="font-normal text-subtle">· {t('repositories', { count: g.repos.length })}</span>}
                </span>
              }
            >
              {g.repos.length === 0 ? (
                <li className="px-4 py-3 text-sm text-muted">{t('theProjectHasNoRepository')}</li>
              ) : (
                g.repos.map((r) => (
                  <li key={codeRepoKey(r)}>
                    <RepoRow repo={r} overview={overview} />
                  </li>
                ))
              )}
            </ListGroup>
          ))}
        </div>
      ) : (
        <ListGroup aria-label={t('projectRepositories')}>
          {sorted.flatMap(([, g]) =>
            g.repos.map((r) => (
              <li key={codeRepoKey(r)}>
                <RepoRow repo={r} overview={overview} />
              </li>
            )),
          )}
        </ListGroup>
      )}
    </section>
  );
}

function RepoRow({ repo: r, overview }: { repo: CodeRepoInfo; overview: CodeIndexOverview }) {
  const { setEnabled, sync } = useCodeMutations();
  const label = r.repoName ?? r.projectName;
  const toggle = (enabled: boolean) =>
    setEnabled.mutate(
      { repo: r, enabled },
      {
        onSuccess: () => toast.success(enabled ? t('codeIndexingTurnedOn', { label }) : t('indexingTurnedOffAndThe', { label })),
        onError: (e) => toast.error(e instanceof Error ? e.message : t('couldNotSave')),
      },
    );
  const skipped = skippedSummary(r.skipped);
  const busy = r.status === 'queued' || r.status === 'syncing';
  const vectors = overview.semantic && r.chunks > 0 ? embeddedProgress(r) : null;
  return (
    <div className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{label}</span>
          {r.repoSlug && r.repoSlug !== label && <code className="text-xs text-subtle">{r.repoSlug}</code>}
          {r.primary && (
            <Badge tone="accent">
              <Star className="size-3" aria-hidden /> {t('primary')}
            </Badge>
          )}
          <CodeStatusBadge status={r.source ? r.status : 'no-repo'} quiet={!r.enabled} />
          {busy && <Spinner className="size-3.5" />}
        </div>
        {r.source && (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
            <span className="font-mono break-all">{r.source}</span>
            {r.branch && (
              <span className="inline-flex items-center gap-1">
                <GitBranch className="size-3" /> {r.branch}
              </span>
            )}
            {r.indexedCommit && <span className="font-mono">{r.indexedCommit.slice(0, 7)}</span>}
          </p>
        )}
        <p className="text-sm text-muted">{repoSentence(r)}</p>
        {r.enabled && r.files > 0 && (
          <p className="text-xs text-subtle tabular-nums">
            {t('files', { count: r.files })} · {formatBytes(r.bytes)} · {t('chunksCount', { count: r.chunks })}
            {vectors !== null && <> · {t('meaning', { progress: vectors === 100 ? t('ready') : `${vectors}%` })}</>}
            {r.lastSyncedAt && <> · {t('checked', { ago: timeAgo(r.lastSyncedAt) })}</>}
          </p>
        )}
        {r.enabled && skipped && <p className="text-xs text-subtle">{skipped}.</p>}
        {r.truncated && <p className="text-xs text-warning">{t('theRepositoryExceedsTheServer')}</p>}
        {r.lastError && (
          <p className="flex items-start gap-1.5 text-xs text-danger">
            <AlertTriangle className="mt-px size-3.5 shrink-0" /> {r.lastError}
          </p>
        )}
      </div>
      {overview.canManage && r.source && overview.available && (
        <div className="flex shrink-0 items-center gap-3 sm:pt-0.5">
          {r.enabled && (
            <Button
              size="sm"
              variant="outline"
              icon={<RefreshCw className="size-4" />}
              loading={sync.isPending && !!sync.variables && codeRepoKey(sync.variables) === codeRepoKey(r)}
              disabled={busy}
              onClick={() => sync.mutate(r)}
            >
              {t('sync')}
            </Button>
          )}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">{t('indexTheCode')}</span>
            <Switch
              checked={r.enabled}
              disabled={setEnabled.isPending}
              label={r.repoName ? t('indexTheCodeOfThe', { repoName: r.repoName, projectName: r.projectName }) : t('indexTheCodeOfThe2', { projectName: r.projectName })}
              onChange={toggle}
            />
          </label>
        </div>
      )}
    </div>
  );
}

function Limits({ overview }: { overview: CodeIndexOverview }) {
  if (!overview.available) return null;
  const { limits } = overview;
  return (
    <section className="space-y-1.5 text-xs text-subtle">
      <p>{t('theServerFetchesOnlyThe', { maxFileKb: limits.maxFileKb, maxFiles: limits.maxFiles, maxTotalMb: limits.maxTotalMb })}</p>
      <p>
        {overview.intervalMinutes > 0 ? t('commitsEvery', { minutes: overview.intervalMinutes }) : t('commitsOnDemand')}{' '}
        {overview.semantic ? t('semanticVectorsAreComputedBy') : t('semanticSearchIsOffThe')}
      </p>
      <p>{t('everyMemberAndEveryAgent')}</p>
    </section>
  );
}

function CodeResults({ loading, result, query, onOpen }: { loading: boolean; result: ReturnType<typeof useCodeSearch>['data']; query: string; onOpen: (hit: CodeSearchHit) => void }) {
  if (loading) return <Spinner className="mx-auto my-10 size-5" />;
  const hits = result?.hits ?? [];
  if (hits.length === 0) {
    return (
      <>
        {result?.fallback && <p className="mb-2 text-xs">{<SearchModeNote mode={result.mode} fallback={result.fallback} />}</p>}
        <ListEmpty icon={<Search />}>{t('nothingFoundInTheCodeTry')}</ListEmpty>
      </>
    );
  }
  return (
    <div>
      <p className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <span>{t('results', { length: hits.length })}</span>
        {result && <SearchModeNote mode={result.mode} fallback={result.fallback} />}
      </p>
      <ListGroup aria-label={t('results', { length: hits.length })}>
        {hits.map((h) => (
          <li key={h.id}>
            <CodeHitRow hit={h} query={query} onOpen={onOpen} />
          </li>
        ))}
      </ListGroup>
    </div>
  );
}

function FileDialog({ hit, onClose }: { hit: CodeSearchHit | null; onClose: () => void }) {
  const file = useCodeFile(hit?.projectId ?? null, hit?.path ?? null, hit?.repoId ?? null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  // open at the matching lines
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
