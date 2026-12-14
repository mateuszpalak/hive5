import { Link } from '@tanstack/react-router';
import { AlertTriangle, GitBranch, RefreshCw, Settings, Sparkles } from 'lucide-react';
import { compareText } from '@/shell';
import { Badge, Button, Spinner, Switch, toast } from '@/ui';
import { codeRepoKey, useCodeMutations } from './api';
import { CodeStatusBadge, embeddedProgress, formatBytes, repoSentence, skippedSummary } from './code';
import { timeAgo } from './labels';
import type { CodeIndexOverview, CodeRepoInfo } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

function groupByProject(overview: CodeIndexOverview): [string, { name: string; repos: CodeRepoInfo[] }][] {
  const groups = new Map<string, { name: string; repos: CodeRepoInfo[] }>();
  for (const p of overview.projects ?? []) groups.set(p.id, { name: p.name, repos: [] });
  for (const r of overview.repos) {
    const g = groups.get(r.projectId) ?? { name: r.projectName, repos: [] };
    g.repos.push(r);
    groups.set(r.projectId, g);
  }
  return [...groups.entries()].sort(([, a], [, b]) => Number(b.repos.some((r) => r.source)) - Number(a.repos.some((r) => r.source)) || compareText(a.name, b.name));
}

export function CodeRepos({ overview }: { overview: CodeIndexOverview | undefined }) {
  const groups = overview ? groupByProject(overview) : [];
  const labelled = groups.length > 1 || groups.some(([, g]) => g.repos.length > 1 || g.repos.some((r) => r.repoName && r.repoName !== g.name));
  return (
    <aside aria-label={t('projectRepositories')} className="flex w-full shrink-0 flex-col gap-2 lg:w-[300px]">
      <h2 className="mb-1 text-xs font-medium text-subtle">{t('projectRepositories')}</h2>
      {!overview ? (
        <Spinner className="mx-auto my-6 size-5" />
      ) : (
        groups.map(([projectId, g]) => (
          <div key={projectId} className="flex flex-col gap-2">
            {labelled && <p className="truncate text-small text-muted">{g.name}</p>}
            {g.repos.length === 0 ? (
              <p className="rounded-lg border border-line px-3 py-2.5 text-small text-muted">{t('theProjectHasNoRepository')}</p>
            ) : (
              g.repos.map((r) => <RepoCard key={codeRepoKey(r)} repo={r} overview={overview} />)
            )}
          </div>
        ))
      )}
      {overview?.canManage && (
        <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1.5 text-small text-muted hover:text-ink">
          <Settings className="size-3.5" aria-hidden /> {t('connectARepositoryInSettings')}
        </Link>
      )}
      <Link to="/settings" search={{ tab: 'knowledge-search' } as never} className="inline-flex items-center gap-1.5 text-small text-muted hover:text-ink">
        <Sparkles className="size-3.5" aria-hidden /> {t('knowledgeSearchSettings')}
      </Link>
    </aside>
  );
}

function RepoStats({ repo: r, semantic }: { repo: CodeRepoInfo; semantic: boolean }) {
  const vectors = semantic && r.chunks > 0 ? embeddedProgress(r) : null;
  return (
    <p className="text-small text-muted tabular-nums">
      {t('files', { count: r.files })} · {formatBytes(r.bytes)} · {t('chunksCount', { count: r.chunks })}
      {vectors !== null && <> · {t('meaning', { progress: vectors === 100 ? t('ready') : `${vectors}%` })}</>}
      {r.lastSyncedAt && <> · {t('checked', { ago: timeAgo(r.lastSyncedAt) })}</>}
    </p>
  );
}

function RepoCard({ repo: r, overview }: { repo: CodeRepoInfo; overview: CodeIndexOverview }) {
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
  const indexed = r.enabled && r.files > 0;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium text-ink">
          {label}
          {r.repoSlug && r.repoSlug !== label && <code className="ml-1.5 font-mono text-xs font-normal text-subtle">{r.repoSlug}</code>}
        </span>
        {busy && <Spinner className="size-3.5" />}
        {r.primary && <Badge tone="tag">{t('primary')}</Badge>}
        <CodeStatusBadge status={r.source ? r.status : 'no-repo'} quiet={!r.enabled} />
      </div>
      {r.source && (
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-small text-subtle">
          <span className="font-mono break-all">{r.source}</span>
          {r.branch && (
            <span className="inline-flex items-center gap-1">
              <GitBranch className="size-3" aria-hidden /> {r.branch}
            </span>
          )}
          {r.indexedCommit && <span className="font-mono">{r.indexedCommit.slice(0, 7)}</span>}
        </p>
      )}
      {(!indexed || r.status !== 'ready') && <p className="text-small text-muted">{repoSentence(r)}</p>}
      {indexed && <RepoStats repo={r} semantic={overview.semantic} />}
      {r.enabled && skipped && <p className="text-small text-subtle">{skipped}.</p>}
      {r.truncated && <p className="text-small text-muted">{t('theRepositoryExceedsTheServer')}</p>}
      {r.lastError && (
        <p className="flex items-start gap-1.5 text-small text-danger">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden /> {r.lastError}
        </p>
      )}
      {overview.canManage && r.source && overview.available && (
        <div className="flex items-center gap-2 pt-0.5">
          {r.enabled && (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw className="size-3.5" />}
              loading={sync.isPending && !!sync.variables && codeRepoKey(sync.variables) === codeRepoKey(r)}
              disabled={busy}
              onClick={() => sync.mutate(r)}
            >
              {t('sync')}
            </Button>
          )}
          <label className="ml-auto flex items-center gap-1.5 text-small text-muted">
            {t('indexTheCode')}
            <Switch
              size="sm"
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
