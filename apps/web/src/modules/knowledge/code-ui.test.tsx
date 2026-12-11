import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { codeRepoKey, withCodeRepo } from './api';
import { CodeHitRow, CodeLines, CoverageList, embeddedProgress, formatBytes, repoSentence, skippedSummary } from './code';
import { knowledgeMessages } from './messages';
import type { CodeIndexOverview, CodeRepoInfo } from './types';

const repo = (over: Partial<CodeRepoInfo> = {}): CodeRepoInfo => ({
  projectId: 'p1',
  projectName: 'Sklep',
  source: 'acme/sklep',
  branch: 'main',
  enabled: false,
  status: 'off',
  indexedCommit: null,
  files: 0,
  bytes: 0,
  chunks: 0,
  embedded: 0,
  skipped: {},
  truncated: false,
  lastError: null,
  lastSyncedAt: null,
  ...over,
});

const overview = (repos: CodeRepoInfo[], over: Partial<CodeIndexOverview> = {}): CodeIndexOverview => ({
  available: true,
  unavailableReason: '',
  semantic: true,
  intervalMinutes: 15,
  limits: { maxFileKb: 256, maxFiles: 5000, maxTotalMb: 40 },
  canManage: true,
  repos,
  ...over,
});

describe('code index labels', () => {
  it('pluralizes in Polish', () => {
    expect([1, 3, 12, 22, 25].map((count) => knowledgeMessages.t('files', { count }))).toEqual(['1 plik', '3 pliki', '12 plików', '22 pliki', '25 plików']);
  });

  it('summarizes skipped files and sizes', () => {
    expect(skippedSummary({})).toBe('');
    expect(skippedSummary({ binary: 1, vendored: 9 })).toBe('Pominięto 10 plików: 9 zależności, build i pliki generowane, 1 binarne');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3.5 * 1024 * 1024)).toBe('3,5 MB');
    expect(embeddedProgress({ chunks: 0, embedded: 0 })).toBe(0);
    expect(embeddedProgress({ chunks: 4, embedded: 1 })).toBe(25);
  });

  it('says plainly whether a repository is searched', () => {
    expect(repoSentence(repo({ source: null }))).toMatch(/nie ma podłączonego repozytorium/);
    expect(repoSentence(repo())).toMatch(/nie jest indeksowany/);
    expect(repoSentence(repo({ enabled: true, status: 'ready', files: 3 }))).toBe('Przeszukiwane: 3 pliki z gałęzi main.');
    expect(repoSentence(repo({ enabled: true, status: 'error', files: 3 }))).toMatch(/poprzednia wersja/);
  });
});

describe('CoverageList', () => {
  it('connected but not indexed: code is a "no" with the reason', () => {
    render(<CoverageList overview={overview([repo(), repo({ projectId: 'p2', source: null })])} />);
    expect(screen.getByText('Kod repozytoriów projektów')).toBeTruthy();
    expect(screen.getByText(/Indeksowane w 0 z 1 projektu/)).toBeTruthy();
    expect(screen.getByText(/samo podłączenie repozytorium niczego nie indeksuje/)).toBeTruthy();
    expect(screen.getByText('Wiadomości i załączniki z czatu')).toBeTruthy();
    expect(screen.getAllByText('Nie:')).toHaveLength(2);
    expect(screen.getByText('Informacja:')).toBeTruthy();
    expect(screen.getByText(/Lokalne zmiany nie są indeksowane/)).toBeTruthy();
  });

  it('partially indexed and server-disabled states', () => {
    const { unmount } = render(<CoverageList overview={overview([repo({ enabled: true, status: 'ready', files: 2 }), repo({ projectId: 'p2' })])} />);
    expect(screen.getByText(/Indeksowane w 1 z 2 projektów/)).toBeTruthy();
    expect(screen.getByText('Częściowo:')).toBeTruthy();
    unmount();
    render(<CoverageList overview={overview([], { available: false, unavailableReason: 'HIVE_CODE_INDEX=off' })} />);
    expect(screen.getByText(/Wyłączone na tym serwerze \(HIVE_CODE_INDEX=off\)/)).toBeTruthy();
  });
});

describe('per repository (PLQ-454)', () => {
  const r1 = repo({ repoId: 'r1', repoName: 'Sklep', repoSlug: 'sklep', primary: true, enabled: true, status: 'ready', files: 2 });
  const r2 = repo({ repoId: 'r2', repoName: 'Płatności', repoSlug: 'payments', primary: false });

  it('counts repositories, not projects', () => {
    render(<CoverageList overview={overview([r1, r2], { projects: [{ id: 'p1', name: 'Sklep' }] })} />);
    expect(screen.getByText(/Indeksowane: 1 z 2 repozytoriów/)).toBeTruthy();
    expect(screen.getByText(/nowe główne repozytorium projektu jest indeksowane od razu/)).toBeTruthy();
  });

  it('replaces a row by repository, and by project on servers before PLQ-454', () => {
    expect(codeRepoKey(r2)).toBe('r2');
    expect(codeRepoKey(repo())).toBe('p1');
    const next = withCodeRepo(overview([r1, r2]), { ...r2, enabled: true, status: 'queued' })!;
    expect(next.repos.map((r) => [r.repoId, r.enabled])).toEqual([
      ['r1', true],
      ['r2', true],
    ]);
    const legacy = withCodeRepo(overview([repo(), repo({ projectId: 'p2' })]), repo({ projectId: 'p2', enabled: true }))!;
    expect(legacy.repos.map((r) => r.enabled)).toEqual([false, true]);
    expect(withCodeRepo(undefined, r1)).toBeUndefined();
  });

  it('names an unusable repository source instead of a missing repository', () => {
    expect(repoSentence({ ...r2, source: null })).toMatch(/Źródło repozytorium jest niepoprawne/);
  });

  it('shows the repository of a search hit', () => {
    const hit = {
      id: '1',
      projectId: 'p1',
      projectName: 'Sklep',
      repoId: 'r2',
      repoName: 'Płatności',
      repoSlug: 'payments',
      path: 'lib/pay.ts',
      language: 'ts',
      startLine: 1,
      endLine: 3,
      symbol: null,
      snippet: 'x',
      snippetStartLine: 1,
      commit: null,
      url: null,
      rank: 1,
    };
    render(<CodeHitRow hit={hit} query="x" onOpen={() => {}} compact />);
    expect(screen.getByText('Płatności')).toBeTruthy();
    expect(screen.getByText('Sklep')).toBeTruthy();
  });
});

describe('CodeLines', () => {
  it('numbers lines from the chunk start and marks query terms', () => {
    const { container } = render(<CodeLines text={'const a = 1;\nexport function searchDetailed() {}'} startLine={41} query="searchDetailed" />);
    expect(container.textContent).toContain('41');
    expect(container.textContent).toContain('42');
    expect(container.querySelector('mark')?.textContent).toBe('searchDetailed');
  });
});
