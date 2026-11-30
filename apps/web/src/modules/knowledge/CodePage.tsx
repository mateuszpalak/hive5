import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, Code2, ExternalLink, FolderKanban, GitBranch, RefreshCw, Search, Settings, Star } from 'lucide-react';
import { Badge, Button, Card, Dialog, EmptyState, Input, Select, Spinner, Switch, toast } from '@/ui';
import { codeRepoKey, useCodeFile, useCodeIndex, useCodeMutations, useCodeSearch } from './api';
import { CodeHitRow, CodeLines, CodeStatusBadge, CoverageList, embeddedProgress, formatBytes, plural, repoSentence, skippedSummary } from './code';
import { KnowledgeHeader, SectionTitle, useSearchParams } from './components';
import { timeAgo } from './labels';
import { SearchModeNote, SearchModeSelect, parseMode } from './semantic';
import type { CodeIndexOverview, CodeRepoInfo, CodeSearchHit, SearchMode } from './types';

interface CodeParams {
  q?: string | undefined;
  projectId?: string | undefined;
  /** PLQ-454: only this repository */
  repoId?: string | undefined;
  mode?: SearchMode | undefined;
}

const clean = (p: CodeParams) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== '')) as Record<string, string>;

/** /knowledge/code — search the indexed code of project repositories + index status per repository. */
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
      <KnowledgeHeader section="code" description="Kod z repozytoriów podłączonych do projektów — przeszukiwany przez ludzi i agentów." />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 border-b border-border bg-bg/95 px-4 py-3 backdrop-blur sm:px-6">
          <div className="mx-auto flex max-w-5xl flex-wrap gap-2">
            <div className="relative min-w-0 flex-1 basis-64">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" />
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Szukaj w kodzie… nazwa funkcji, ścieżka albo pytanie"
                className="pl-8"
                aria-label="Szukaj w kodzie"
                disabled={indexedRepos.length === 0 && !searching}
              />
            </div>
            <Select
              value={filters.projectId ?? ''}
              onChange={(e) => setFilters({ ...filters, projectId: e.target.value || undefined, repoId: undefined }, true)}
              aria-label="Projekt"
              className="w-auto max-w-48 shrink-0"
            >
              <option value="">Wszystkie projekty</option>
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
                aria-label="Repozytorium"
                className="w-auto max-w-56 shrink-0"
              >
                <option value="">Wszystkie repozytoria</option>
                {repoChoices.map((r) => (
                  <option key={r.repoId} value={r.repoId}>
                    {filters.projectId ? r.repoName : `${r.projectName} / ${r.repoName}`}
                  </option>
                ))}
              </Select>
            )}
            <SearchModeSelect value={filters.mode} onChange={(mode) => setFilters({ ...filters, mode }, true)} />
          </div>
        </div>
        <div className="mx-auto max-w-5xl space-y-8 px-4 py-5 sm:px-6">
          {searching ? (
            <CodeResults loading={search.isLoading} result={search.data} query={filters.q ?? ''} onOpen={setOpen} />
          ) : overview.isLoading || !overview.data ? (
            <Spinner className="mx-auto my-10 size-5" />
          ) : (
            <>
              {indexedRepos.length === 0 && <NothingIndexed overview={overview.data} />}
              <Repositories overview={overview.data} />
              <section>
                <SectionTitle>Co obejmuje wyszukiwanie w Wiedzy</SectionTitle>
                <Card className="px-4">
                  <CoverageList overview={overview.data} />
                </Card>
              </section>
              <Limits overview={overview.data} />
            </>
          )}
        </div>
      </div>
      <FileDialog hit={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function NothingIndexed({ overview }: { overview: CodeIndexOverview }) {
  const withRepo = overview.repos.filter((r) => r.source).length;
  const description = !overview.available
    ? `Indeksowanie kodu jest wyłączone na tym serwerze${overview.unavailableReason ? ` — ${overview.unavailableReason}` : ''}.`
    : withRepo === 0
      ? 'Żaden projekt nie ma podłączonego repozytorium. Podłącz je w Ustawienia → Projekty, a potem włącz tu indeksowanie.'
      : overview.canManage
        ? 'Włącz indeksowanie kodu przy wybranym repozytorium poniżej.'
        : 'Podłączone repozytoria nie są jeszcze indeksowane. Indeksowanie włącza administrator organizacji.';
  return <EmptyState icon={<Code2 />} title="Kod nie jest jeszcze przeszukiwany" description={description} />;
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
  const sorted = [...groups.entries()].sort(([, a], [, b]) => Number(b.repos.some((r) => r.source)) - Number(a.repos.some((r) => r.source)) || a.name.localeCompare(b.name, 'pl'));
  const perRepo = overview.repos.some((r) => r.repoId) || !!overview.projects;
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <SectionTitle className="pb-0">Repozytoria projektów</SectionTitle>
        {overview.canManage && (
          <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
            <Settings className="size-3.5" /> Podłącz repozytorium w Ustawienia → Projekty
          </Link>
        )}
      </div>
      {perRepo ? (
        <div className="space-y-3">
          {sorted.map(([projectId, g]) => (
            <div key={projectId} className="overflow-hidden rounded-xl border border-border bg-surface">
              <p className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-2 text-xs font-medium text-muted">
                <FolderKanban className="size-3.5" aria-hidden /> {g.name}
                {g.repos.length > 1 && (
                  <span className="font-normal text-subtle">
                    · {g.repos.length} {plural(g.repos.length, 'repozytorium', 'repozytoria', 'repozytoriów')}
                  </span>
                )}
              </p>
              {g.repos.length === 0 ? (
                <p className="px-4 py-3 text-sm text-muted">Projekt nie ma repozytorium. Dodaj je w Ustawienia → Projekty.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {g.repos.map((r) => (
                    <li key={codeRepoKey(r)}>
                      <RepoRow repo={r} overview={overview} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
          {sorted.flatMap(([, g]) =>
            g.repos.map((r) => (
              <li key={codeRepoKey(r)}>
                <RepoRow repo={r} overview={overview} />
              </li>
            )),
          )}
        </ul>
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
        onSuccess: () => toast.success(enabled ? `Włączono indeksowanie kodu: ${label}` : `Wyłączono indeksowanie i usunięto kod z indeksu: ${label}`),
        onError: (e) => toast.error(e instanceof Error ? e.message : 'Nie udało się zapisać'),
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
              <Star className="size-3" aria-hidden /> Główne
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
            {r.files} {plural(r.files, 'plik', 'pliki', 'plików')} · {formatBytes(r.bytes)} · {r.chunks} {plural(r.chunks, 'fragment', 'fragmenty', 'fragmentów')}
            {vectors !== null && <> · znaczenie: {vectors === 100 ? 'gotowe' : `${vectors}%`}</>}
            {r.lastSyncedAt && <> · sprawdzono {timeAgo(r.lastSyncedAt)}</>}
          </p>
        )}
        {r.enabled && skipped && <p className="text-xs text-subtle">{skipped}.</p>}
        {r.truncated && <p className="text-xs text-warning">Repozytorium przekracza limit serwera — zaindeksowano tylko część plików.</p>}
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
              Synchronizuj
            </Button>
          )}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">Indeksuj kod</span>
            <Switch
              checked={r.enabled}
              disabled={setEnabled.isPending}
              label={r.repoName ? `Indeksuj kod repozytorium ${r.repoName} (${r.projectName})` : `Indeksuj kod projektu ${r.projectName}`}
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
      <p>
        Serwer pobiera tylko ostatni commit wybranej gałęzi (płytka kopia, bez historii) i czyta pliki zatwierdzone w repozytorium — to, co wyklucza .gitignore, nigdy tu nie trafia. Pomijane są
        zależności, katalogi build, pliki lock, zminifikowane, binarne i większe niż {limits.maxFileKb} KB; limit na repozytorium: {limits.maxFiles} plików / {limits.maxTotalMb} MB tekstu.
      </p>
      <p>
        {overview.intervalMinutes > 0 ? `Nowe commity są sprawdzane co ${overview.intervalMinutes} min` : 'Nowe commity są pobierane na żądanie'}, a także po scaleniu pull requesta (integracja
        GitHub). Zmienione pliki są indeksowane ponownie, niezmienione zostają.{' '}
        {overview.semantic
          ? 'Wektory znaczeniowe liczy lokalny model na serwerze — kod nie opuszcza Hive5.'
          : 'Wyszukiwanie znaczeniowe jest wyłączone — kod jest przeszukiwany po słowach kluczowych.'}
      </p>
      <p>Zaindeksowany kod widzi każdy członek organizacji i każdy agent organizacji (tak jak dokumenty projektów) — także osoby bez dostępu do repozytorium na GitHubie.</p>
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
        <EmptyState
          icon={<Search />}
          title="Nic nie znaleziono w kodzie"
          description="Spróbuj nazwy funkcji, fragmentu ścieżki albo innych słów. Przeszukiwane są tylko repozytoria z włączonym indeksowaniem kodu."
        />
      </>
    );
  }
  return (
    <div>
      <p className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <span>Wyniki: {hits.length}</span>
        {result && <SearchModeNote mode={result.mode} fallback={result.fallback} />}
      </p>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        {hits.map((h) => (
          <li key={h.id}>
            <CodeHitRow hit={h} query={query} onOpen={onOpen} />
          </li>
        ))}
      </ul>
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
              {hit?.repoName ? `${hit.projectName} / ${hit.repoName}` : hit?.projectName} · linie {file.data.startLine}–{file.data.endLine} z {file.data.totalLines} · commit{' '}
              <span className="font-mono">{file.data.commit.slice(0, 7)}</span>
            </span>
            {file.data.url && (
              <a href={file.data.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
                Otwórz na GitHubie <ExternalLink className="size-3" />
              </a>
            )}
          </p>
          <CodeLines text={file.data.content} startLine={file.data.startLine} focus={hit ? { from: hit.startLine, to: hit.endLine } : undefined} className="max-h-[65vh] overflow-y-auto" />
        </div>
      ) : (
        <p className="text-sm text-muted">Nie udało się wczytać pliku — mógł zniknąć z indeksu po ostatniej synchronizacji.</p>
      )}
    </Dialog>
  );
}
