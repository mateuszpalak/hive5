import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, FileCode2, FolderGit2, FolderKanban, Minus, X } from 'lucide-react';
import { Badge, cn, type BadgeTone } from '@/ui';
import { MatchBadges } from './semantic';
import type { CodeIndexOverview, CodeRepoInfo, CodeRepoStatus, CodeSearchHit } from './types';

/** UI labels of the code index (Knowledge → Code). */
export const CODE_STATUS_LABEL: Record<CodeRepoStatus, string> = {
  off: 'Nie indeksowane',
  'no-repo': 'Brak repozytorium',
  queued: 'W kolejce',
  syncing: 'Synchronizacja…',
  ready: 'Zaindeksowane',
  error: 'Błąd',
};

export const CODE_STATUS_TONE: Record<CodeRepoStatus, BadgeTone> = {
  off: 'neutral',
  'no-repo': 'warning',
  queued: 'info',
  syncing: 'info',
  ready: 'success',
  error: 'danger',
};

const SKIP_LABEL: Record<string, string> = {
  vendored: 'zależności, build i pliki generowane',
  unsupported: 'nie kod (obrazy, inne formaty)',
  size: 'za duże',
  binary: 'binarne',
  limit: 'ponad limit serwera',
};

/** "skipped 12 files: 9 dependencies…, 3 binary" ('' when nothing was skipped). */
export function skippedSummary(skipped: Record<string, number>): string {
  const parts = Object.entries(skipped)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${SKIP_LABEL[k] ?? k}`);
  const total = Object.values(skipped).reduce((a, b) => a + b, 0);
  return total ? `Pominięto ${total} ${plural(total, 'plik', 'pliki', 'plików')}: ${parts.join(', ')}` : '';
}

export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

/** 0..100 % of chunks with a vector */
export function embeddedProgress(r: Pick<CodeRepoInfo, 'chunks' | 'embedded'>): number {
  if (r.chunks <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((r.embedded / r.chunks) * 100)));
}

/** Short answer to "is my code in Wiedza?" for one repository (one project on older servers). */
export function repoSentence(r: CodeRepoInfo): string {
  if (!r.source) return r.repoId ? 'Źródło repozytorium jest niepoprawne. Popraw je w Ustawienia → Projekty.' : 'Projekt nie ma podłączonego repozytorium — ustaw je w Ustawienia → Projekty.';
  switch (r.status) {
    case 'off':
      return 'Repozytorium jest podłączone, ale jego kod nie jest indeksowany — Wiedza go nie przeszukuje.';
    case 'no-repo':
      return r.repoId ? 'Indeksowanie włączone, ale źródła repozytorium nie da się odczytać.' : 'Indeksowanie włączone, ale projekt nie ma repozytorium.';
    case 'queued':
      return 'Czeka na synchronizację.';
    case 'syncing':
      return 'Pobieranie i dzielenie plików na fragmenty…';
    case 'ready':
      return `Przeszukiwane: ${r.files} ${plural(r.files, 'plik', 'pliki', 'plików')} z gałęzi ${r.branch ?? 'domyślnej'}.`;
    case 'error':
      return r.files > 0 ? 'Ostatnia synchronizacja nie powiodła się — przeszukiwana jest poprzednia wersja.' : 'Synchronizacja nie powiodła się.';
  }
}

/** Status pill of a repository. */
export function CodeStatusBadge({ status, quiet = false }: { status: CodeRepoStatus; quiet?: boolean }) {
  return <Badge tone={quiet ? 'neutral' : CODE_STATUS_TONE[status]}>{CODE_STATUS_LABEL[status]}</Badge>;
}

function CoverageRow({ state, title, detail }: { state: 'yes' | 'partial' | 'no'; title: ReactNode; detail: ReactNode }) {
  const icon =
    state === 'yes' ? (
      <Check className="size-4 text-success" aria-hidden />
    ) : state === 'partial' ? (
      <Minus className="size-4 text-warning" aria-hidden />
    ) : (
      <X className="size-4 text-subtle" aria-hidden />
    );
  const label = state === 'yes' ? 'Tak' : state === 'partial' ? 'Częściowo' : 'Nie';
  return (
    <li className="flex gap-3 py-2.5">
      <span className="mt-0.5 shrink-0" title={label}>
        {icon}
        <span className="sr-only">{label}: </span>
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm text-muted">{detail}</p>
      </div>
    </li>
  );
}

/**
 * What the Wiedza search covers — the in-product answer to "is my code / chat / file indexed?".
 * Shown on Knowledge → Code and in Settings → Knowledge.
 */
export function CoverageList({ overview, className }: { overview: CodeIndexOverview | undefined; className?: string }) {
  const withRepo = overview?.repos.filter((r) => r.source) ?? [];
  const indexed = withRepo.filter((r) => r.enabled && (r.status === 'ready' || r.files > 0));
  const codeState: 'yes' | 'partial' | 'no' = indexed.length === 0 ? 'no' : indexed.length === withRepo.length ? 'yes' : 'partial';
  // PLQ-454: rows are repositories; an older server sends one row per project
  const perRepo = withRepo.some((r) => r.repoId);
  const codeDetail = !overview
    ? 'Sprawdzanie…'
    : !overview.available
      ? `Wyłączone na tym serwerze${overview.unavailableReason ? ` (${overview.unavailableReason})` : ''}.`
      : withRepo.length === 0
        ? 'Żaden projekt nie ma podłączonego repozytorium (Ustawienia → Projekty).'
        : perRepo
          ? `Indeksowane: ${indexed.length} z ${withRepo.length} ${plural(withRepo.length, 'repozytorium', 'repozytoriów', 'repozytoriów')}. Indeksowanie włącza się osobno dla każdego repozytorium; nowe główne repozytorium projektu jest indeksowane od razu.`
          : `Indeksowane w ${indexed.length} z ${withRepo.length} ${plural(withRepo.length, 'projektu', 'projektów', 'projektów')} z repozytorium. Administrator włącza to dla każdego projektu osobno — samo podłączenie repozytorium niczego nie indeksuje.`;
  return (
    <ul className={cn('divide-y divide-border', className)} aria-label="Co obejmuje wyszukiwanie w Wiedzy">
      <CoverageRow state="yes" title="Dokumenty i pamięć" detail="Notatki, PRD, ADR, zasady i wpisy pamięci — słowa kluczowe oraz znaczenie, gdy wyszukiwanie znaczeniowe jest włączone." />
      <CoverageRow state={codeState} title="Kod repozytoriów projektów" detail={codeDetail} />
      <CoverageRow state="no" title="Wiadomości i załączniki z czatu" detail="Mają osobne wyszukiwanie w czacie. Rozmowę można zapisać do wiedzy jako dokument (menu wiadomości → Zapisz do wiedzy)." />
      <CoverageRow
        state="no"
        title="Lokalne kopie repozytoriów na urządzeniach"
        detail="Niezatwierdzone zmiany i gałęzie z komputerów (hive5-core) nie trafiają do indeksu — indeksowana jest gałąź repozytorium pobrana przez serwer."
      />
    </ul>
  );
}

/** Lines of code with line numbers; query terms are marked. */
export function CodeLines({ text, startLine, query, className, focus }: { text: string; startLine: number; query?: string; className?: string; focus?: { from: number; to: number } | undefined }) {
  const terms = (query ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_$]+/u)
    .filter((t) => t.length > 1);
  const lines = text.split('\n');
  const width = String(startLine + lines.length - 1).length;
  return (
    <pre className={cn('overflow-x-auto rounded-lg border border-border bg-surface-2 py-2 font-mono text-xs leading-5 scrollbar-thin', className)}>
      <code>
        {lines.map((line, i) => (
          <span key={i} data-line={startLine + i} className={cn('flex', focus && startLine + i >= focus.from && startLine + i <= focus.to && 'bg-accent-soft/60')}>
            <span className="sticky left-0 shrink-0 bg-surface-2 pr-3 pl-3 text-right text-subtle tabular-nums select-none" style={{ minWidth: `${width + 2.5}ch` }}>
              {startLine + i}
            </span>
            <span className="pr-3 whitespace-pre">{mark(line, terms)}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}

function mark(line: string, terms: string[]): ReactNode {
  if (!terms.length || !line) return line || ' ';
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const parts = line.split(re);
  return parts.map((p, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-accent-soft text-fg">
        {p}
      </mark>
    ) : (
      p
    ),
  );
}

/** One code search hit: path:lines, symbol, project, snippet. */
export function CodeHitRow({ hit, query, onOpen, compact = false }: { hit: CodeSearchHit; query: string; onOpen?: (hit: CodeSearchHit) => void; compact?: boolean }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <FileCode2 className="size-4 shrink-0 text-subtle" aria-hidden />
        {onOpen ? (
          <button type="button" onClick={() => onOpen(hit)} className="min-w-0 text-left font-mono text-[13px] font-medium break-all hover:underline">
            {hit.path}
            <span className="text-subtle">
              :{hit.startLine}–{hit.endLine}
            </span>
          </button>
        ) : (
          <Link
            to="/knowledge/code"
            search={{ q: query, projectId: hit.projectId, ...(hit.repoId ? { repoId: hit.repoId } : {}) } as never}
            className="min-w-0 font-mono text-[13px] font-medium break-all hover:underline"
          >
            {hit.path}
            <span className="text-subtle">
              :{hit.startLine}–{hit.endLine}
            </span>
          </Link>
        )}
        {hit.symbol && <Badge tone="accent">{hit.symbol}</Badge>}
        <Badge>
          <FolderKanban className="size-3" /> {hit.projectName}
        </Badge>
        {hit.repoName && (
          <Badge>
            <FolderGit2 className="size-3" /> {hit.repoName}
          </Badge>
        )}
        <Badge>{hit.language}</Badge>
        <MatchBadges matchedBy={hit.matchedBy} score={hit.score} />
        {hit.url && (
          <a href={hit.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
            GitHub <ExternalLink className="size-3" />
          </a>
        )}
      </div>
      {!compact && <CodeLines text={hit.snippet} startLine={hit.snippetStartLine} query={query} />}
    </div>
  );
}
