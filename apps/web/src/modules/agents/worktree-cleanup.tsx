import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FolderGit2, Trash2 } from 'lucide-react';
import type { Id, WorktreeCleanup, WorktreeCleanupBlocker, WorktreeCleanupListing, WorktreeCleanupStatus, WorktreeMergeCleanup } from '@hive/contracts';
import { api, lazyRecord, useServerCapability, useSession } from '@/shell';
import { Badge, Button, Field, ListEmpty, ListGroup, ListSection, Select, Spinner, toast, type BadgeTone } from '@/ui';
import { relativeTime } from './format';
import { rulesMessages } from './rules.messages';

const { t } = rulesMessages;

/**
 * PLQ-437 Settings > Agent worktrees: the "remove worktree after merge" setting (admins) and the
 * worktrees of merged pull requests that wait for a decision. The branch always stays.
 */

export const worktreeCleanupKeys = {
  list: (orgId: Id) => ['agents', 'worktree-cleanups', orgId] as const,
  all: ['agents', 'worktree-cleanups'] as const,
};

const MODES = ['auto', 'ask', 'never'] as const satisfies readonly WorktreeMergeCleanup[];

export const MODE_LABEL: Readonly<Record<WorktreeMergeCleanup, string>> = lazyRecord(MODES, (m) => t(`wt.mode.${m}`));

const MODE_HELP: Readonly<Record<WorktreeMergeCleanup, string>> = lazyRecord(MODES, (m) => t(`wt.help.${m}`));

const BLOCKER_LABEL: Readonly<Record<WorktreeCleanupBlocker, string>> = lazyRecord(['dirty', 'unmerged_commits', 'active_run'], (b) => t(`wt.blocker.${b}`));

const STATUS_TONE: Record<WorktreeCleanupStatus, BadgeTone> = { pending: 'waiting', removed: 'success', kept: 'neutral', failed: 'danger' };
const status = (s: WorktreeCleanupStatus) => ({ label: t(`wt.status.${s}`), tone: STATUS_TONE[s] });

export function useWorktreeCleanups() {
  const { org } = useSession();
  const supported = useServerCapability('worktree-cleanup') !== false;
  return useQuery({
    queryKey: worktreeCleanupKeys.list(org.id),
    enabled: supported,
    queryFn: () => api.get<WorktreeCleanupListing>('/api/agents/worktree-cleanups'),
  });
}

function useSetMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (onMerge: WorktreeMergeCleanup) => api.put<{ onMerge: WorktreeMergeCleanup }>('/api/agents/worktree-cleanups/settings', { onMerge }),
    onSuccess: ({ onMerge }) => {
      toast.success(t('saved'), { description: t('wt.savedHint', { mode: MODE_LABEL[onMerge] }) });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
    onError: (err) => toast.error(t('wt.saveFailed'), { description: (err as Error).message }),
  });
}

function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: Id; action: 'remove' | 'keep' }) => api.post<{ cleanup: WorktreeCleanup }>(`/api/agents/worktree-cleanups/${input.id}/${input.action}`, {}),
    onSuccess: ({ cleanup }) => {
      toast.success(cleanup.status === 'removed' ? t('wt.removed') : t('wt.kept'), { description: t('wt.branchStays', { branch: cleanup.branch }) });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
    onError: (err) => {
      toast.error(t('wt.failed'), { description: (err as Error).message });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
  });
}

function CleanupRow({ cleanup }: { cleanup: WorktreeCleanup }) {
  const decide = useDecide();
  const state = status(cleanup.status);
  const busy = decide.isPending ? decide.variables?.action : null;
  return (
    <li className="flex min-h-12 min-w-0 flex-col gap-x-3 gap-y-2 px-4 py-3 sm:flex-row sm:items-start">
      <span className="hidden size-8 shrink-0 place-items-center text-muted sm:grid" aria-hidden>
        <FolderGit2 className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-mono text-[13px] [overflow-wrap:anywhere] text-fg">{cleanup.branch}</p>
        <p className="text-xs text-muted">
          {cleanup.taskTitle ? `${cleanup.taskTitle} · ` : ''}
          {cleanup.projectName ? `${cleanup.projectName} · ` : ''}
          {cleanup.pullUrl ? (
            <a href={cleanup.pullUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline">
              PR #{cleanup.pullNumber} <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : (
            `PR #${cleanup.pullNumber}`
          )}{' '}
          {t('wt.merged', { when: relativeTime(cleanup.createdAt) })}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={state.tone}>{state.label}</Badge>
          {cleanup.automatic && <Badge tone="neutral">{t('wt.automatic')}</Badge>}
          {cleanup.status === 'pending' &&
            cleanup.blockers.map((b) => (
              <Badge key={b} tone="warning">
                {BLOCKER_LABEL[b]}
              </Badge>
            ))}
          {cleanup.decidedByName && cleanup.status !== 'pending' && <span className="text-xs text-muted">{cleanup.decidedByName}</span>}
        </div>
        {cleanup.error && <p className="text-xs text-danger">{cleanup.error}</p>}
      </div>
      {cleanup.canDecide && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            variant="primary"
            icon={<Trash2 className="size-4" />}
            loading={busy === 'remove'}
            disabled={decide.isPending}
            aria-label={t('wt.removeLabel', { branch: cleanup.branch })}
            onClick={() => decide.mutate({ id: cleanup.id, action: 'remove' })}
          >
            {t('wt.remove')}
          </Button>
          <Button variant="ghost" loading={busy === 'keep'} disabled={decide.isPending} onClick={() => decide.mutate({ id: cleanup.id, action: 'keep' })}>
            {t('wt.keep')}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Settings > Agent worktrees: two flat sections (D69), the setting and the worktrees as a grouped list */
export function WorktreeCleanupPanel() {
  const supported = useServerCapability('worktree-cleanup') !== false;
  const query = useWorktreeCleanups();
  const setMode = useSetMode();
  if (!supported)
    return (
      <ListSection title={t('wt.title')}>
        <ListEmpty>{t('wt.unsupported')}</ListEmpty>
      </ListSection>
    );
  const data = query.data;
  const pending = data?.cleanups.filter((c) => c.status === 'pending') ?? [];
  const history = data?.cleanups.filter((c) => c.status !== 'pending') ?? [];
  return (
    <div className="space-y-8">
      <ListSection title={t('wt.settingTitle')} description={t('wt.settingHelp')}>
        <div className="space-y-2">
          {query.isLoading ? (
            <Spinner />
          ) : !data ? (
            <p className="text-sm text-muted">{t('wt.loadFailed')}</p>
          ) : (
            <Field label={t('wt.afterMerge')} help={`${MODE_HELP[data.onMerge]}${data.canManage ? '' : t('wt.adminChanges')}`}>
              {(p) => (
                <Select {...p} value={data.onMerge} disabled={!data.canManage || setMode.isPending} onChange={(e) => setMode.mutate(e.target.value as WorktreeMergeCleanup)} className="sm:max-w-xs">
                  {(Object.keys(MODE_LABEL) as WorktreeMergeCleanup[]).map((m) => (
                    <option key={m} value={m}>
                      {MODE_LABEL[m]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <p className="text-xs text-subtle">{t('wt.webhook')}</p>
        </div>
      </ListSection>
      {data && (
        <ListSection title={t('wt.listTitle')} description={data.canManage ? t('wt.listAdmin') : t('wt.listMember')}>
          {pending.length + history.length === 0 ? (
            <ListEmpty>{t('wt.empty')}</ListEmpty>
          ) : (
            <ListGroup aria-label={t('wt.listTitle')}>
              {[...pending, ...history].map((c) => (
                <CleanupRow key={c.id} cleanup={c} />
              ))}
            </ListGroup>
          )}
        </ListSection>
      )}
    </div>
  );
}
