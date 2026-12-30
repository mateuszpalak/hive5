import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { errorMessage, readinessChanges, type ProjectRepo, type ReadinessItem, type ReadinessReport, type ReadinessState, type RepoReadiness } from '@hive/contracts';
import { formatDateTime, useProjectRepos, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Disclosure, ErrorState, Spinner, toast, type BadgeTone } from '@/ui';
import { useCheckRepo, useFixTask, useProjectReadiness } from './api';
import { readinessMessages } from './messages';

const TONES: Record<ReadinessState, BadgeTone> = { ok: 'success', problem: 'warning', unknown: 'neutral' };

const when = (at: string) => formatDateTime(at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ProjectReadiness({ projectId }: ProjectSlotProps) {
  const { t } = readinessMessages.useT();
  const { repos, isLoading } = useProjectRepos(projectId);
  const readiness = useProjectReadiness(projectId);
  return (
    <section aria-label={t('title')} className="space-y-2 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{t('title')}</h3>
      <p className="text-xs text-muted">{t('intro')}</p>
      {readiness.isError ? (
        <ErrorState size="sm" title={t('loadFailed')} error={readiness.error} onRetry={() => void readiness.refetch()} retrying={readiness.isFetching} />
      ) : isLoading || !readiness.data ? (
        <Spinner className="size-4" />
      ) : repos.length === 0 ? (
        <p className="text-sm text-muted">{t('noRepos')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {repos.map((repo) => (
            <RepoReport key={repo.id} repo={repo} readiness={readiness.data.repos.find((r) => r.repoId === repo.id) ?? null} canCheck={readiness.data.canCheck} />
          ))}
        </ul>
      )}
    </section>
  );
}

function RepoReport({ repo, readiness, canCheck }: { repo: ProjectRepo; readiness: RepoReadiness | null; canCheck: boolean }) {
  const { t } = readinessMessages.useT();
  const check = useCheckRepo(repo.projectId);
  const report = readiness?.report ?? null;
  const label = report ? t('checkAgain') : t('check');
  const run = () => check.mutate(repo.id, { onError: (err) => toast.error(t('checkFailed'), { description: errorMessage(err) }) });
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{repo.name}</p>
        {canCheck && (
          <Button size="sm" variant="outline" loading={check.isPending} aria-label={`${label}: ${repo.name}`} onClick={run}>
            {label}
          </Button>
        )}
      </div>
      {report ? <Report repo={repo} report={report} readiness={readiness!} /> : <p className="text-xs text-muted">{t(canCheck ? 'neverChecked' : 'neverCheckedMember')}</p>}
    </li>
  );
}

function Report({ repo, report, readiness }: { repo: ProjectRepo; report: ReadinessReport; readiness: RepoReadiness }) {
  const { t } = readinessMessages.useT();
  const of = (state: ReadinessState) => report.items.filter((i) => i.state === state);
  const [ok, problems, unknown] = [of('ok'), of('problem'), of('unknown')];
  const checked = report.checkedBy ? t('checkedBy', { when: when(report.checkedAt), name: report.checkedBy.name }) : t('checkedAt', { when: when(report.checkedAt) });
  const source = report.commit ? t('version', { branch: report.branch ?? '', commit: report.commit.slice(0, 7) }) : t('noFiles');
  return (
    <div className="space-y-2">
      <p className="text-sm">{t('summary', { ok: ok.length, all: report.items.length, problems: problems.length, unknown: unknown.length })}</p>
      <p className="text-xs break-words text-muted">
        {checked} {source}
      </p>
      <Changes report={report} previous={readiness.previous} />
      {problems.length + unknown.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {problems.map((item) => (
            <ItemRow key={item.check} item={item}>
              <p className="text-xs text-muted">{t(`why.${item.check}`)}</p>
              <FixButton repo={repo} item={item} taskId={readiness.openTasks.find((o) => o.check === item.check)?.taskId ?? null} />
            </ItemRow>
          ))}
          {[...Map.groupBy(unknown, (i) => i.reason).values()].map((items) => (
            <ItemRow key={items[0]!.reason} item={items[0]!} title={items.map((i) => t(`check.${i.check}`)).join(', ')} />
          ))}
        </ul>
      )}
      {ok.length > 0 && (
        <Disclosure title={t('inPlace', { count: ok.length })}>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {ok.map((item) => (
              <ItemRow key={item.check} item={item} />
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

function Changes({ report, previous }: { report: ReadinessReport; previous: ReadinessReport | null }) {
  const { t } = readinessMessages.useT();
  if (!previous) return null;
  const changes = readinessChanges(previous, report);
  if (changes.length === 0) return <p className="text-xs text-muted">{t('noChanges', { when: when(previous.checkedAt) })}</p>;
  return (
    <div className="text-xs">
      <p className="text-muted">{t('changes', { when: when(previous.checkedAt) })}</p>
      <ul className="list-disc pl-4">
        {changes.map((c) => (
          <li key={c.check}>{t('change', { check: t(`check.${c.check}`), from: t(`state.${c.from}`), to: t(`state.${c.to}`) })}</li>
        ))}
      </ul>
    </div>
  );
}

function ItemRow({ item, title, children }: { item: ReadinessItem; title?: string; children?: ReactNode }) {
  const { t } = readinessMessages.useT();
  return (
    <li className="space-y-1.5 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium">{title ?? t(`check.${item.check}`)}</p>
        <Badge tone={TONES[item.state]}>{t(`state.${item.state}`)}</Badge>
      </div>
      <p className="text-xs break-words">
        {t(`reason.${item.reason}`)}
        {item.at && ` ${t('lastRun', { when: when(item.at) })}`}
        {item.evidence && <code className="ml-1 font-mono break-all text-muted">{item.evidence}</code>}
      </p>
      {children}
    </li>
  );
}

function FixButton({ repo, item, taskId }: { repo: ProjectRepo; item: ReadinessItem; taskId: string | null }) {
  const { t } = readinessMessages.useT();
  const fix = useFixTask(repo.projectId, repo.id);
  const about = `${t(`check.${item.check}`)}, ${repo.name}`;
  if (taskId) {
    return (
      <Link to="/tasks/$taskId" params={{ taskId }} aria-label={`${t('openTask')}: ${about}`} className="inline-flex min-h-control-sm items-center text-xs font-medium text-link hover:underline">
        {t('openTask')}
      </Link>
    );
  }
  const create = () =>
    fix.mutate(item.check, {
      onSuccess: ({ reused }) => toast.success(t(reused ? 'taskReused' : 'taskCreated'), { description: t('taskNext') }),
      onError: (err) => toast.error(t('fixFailed'), { description: errorMessage(err) }),
    });
  return (
    <Button size="sm" loading={fix.isPending} aria-label={`${t('fix')}: ${about}`} onClick={create}>
      {t('fix')}
    </Button>
  );
}
