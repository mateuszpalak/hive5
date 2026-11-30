import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FolderGit2, Trash2 } from 'lucide-react';
import type { Id, WorktreeCleanup, WorktreeCleanupBlocker, WorktreeCleanupListing, WorktreeCleanupStatus, WorktreeMergeCleanup } from '@hive/contracts';
import { api, useServerCapability, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, Field, Select, Spinner, toast, type BadgeTone } from '@/ui';
import { relativeTime } from './format';

/**
 * PLQ-437 Settings > Agent worktrees: the "remove worktree after merge" setting (admins) and the
 * worktrees of merged pull requests that wait for a decision. The branch always stays.
 */

export const worktreeCleanupKeys = {
  list: (orgId: Id) => ['agents', 'worktree-cleanups', orgId] as const,
  all: ['agents', 'worktree-cleanups'] as const,
};

export const MODE_LABEL: Record<WorktreeMergeCleanup, string> = {
  auto: 'Automatycznie',
  ask: 'Zapytaj',
  never: 'Nigdy',
};

const MODE_HELP: Record<WorktreeMergeCleanup, string> = {
  auto: 'Worktree znika od razu po scaleniu PR, jeśli nic by nie przepadło. W innym razie Hive5 pyta.',
  ask: 'Po scaleniu PR osoby, które uruchamiały tam agenta, dostają pytanie, czy usunąć worktree.',
  never: 'Worktree zostają na serwerze, dopóki ktoś ich nie usunie.',
};

const BLOCKER_LABEL: Record<WorktreeCleanupBlocker, string> = {
  dirty: 'Niezapisane zmiany w plikach',
  unmerged_commits: 'Commity spoza scalonego PR',
  active_run: 'Agent pracuje teraz w tym worktree',
};

const STATUS: Record<WorktreeCleanupStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: 'Czeka na decyzję', tone: 'waiting' },
  removed: { label: 'Usunięto', tone: 'success' },
  kept: { label: 'Zostawiono', tone: 'neutral' },
  failed: { label: 'Nie udało się usunąć', tone: 'danger' },
};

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
      toast.success('Zapisano', { description: `Usuwaj worktree po scaleniu: ${MODE_LABEL[onMerge]}` });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
    onError: (err) => toast.error('Nie udało się zapisać ustawienia', { description: (err as Error).message }),
  });
}

function useDecide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: Id; action: 'remove' | 'keep' }) => api.post<{ cleanup: WorktreeCleanup }>(`/api/agents/worktree-cleanups/${input.id}/${input.action}`, {}),
    onSuccess: ({ cleanup }) => {
      toast.success(cleanup.status === 'removed' ? 'Usunięto worktree' : 'Worktree zostaje', { description: `Gałąź ${cleanup.branch} zostaje w repozytorium.` });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
    onError: (err) => {
      toast.error('Nie udało się', { description: (err as Error).message });
      void qc.invalidateQueries({ queryKey: worktreeCleanupKeys.all });
    },
  });
}

function CleanupRow({ cleanup }: { cleanup: WorktreeCleanup }) {
  const decide = useDecide();
  const status = STATUS[cleanup.status];
  const busy = decide.isPending ? decide.variables?.action : null;
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-start">
      <FolderGit2 className="mt-0.5 hidden size-4 shrink-0 text-muted sm:block" aria-hidden />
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
          · scalony {relativeTime(cleanup.createdAt)}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={status.tone}>{status.label}</Badge>
          {cleanup.automatic && <Badge tone="neutral">automatycznie</Badge>}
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
            size="sm"
            variant="primary"
            icon={<Trash2 className="size-4" />}
            loading={busy === 'remove'}
            disabled={decide.isPending}
            aria-label={`Usuń worktree ${cleanup.branch}`}
            onClick={() => decide.mutate({ id: cleanup.id, action: 'remove' })}
          >
            Usuń worktree
          </Button>
          <Button size="sm" variant="ghost" loading={busy === 'keep'} disabled={decide.isPending} onClick={() => decide.mutate({ id: cleanup.id, action: 'keep' })}>
            Zostaw
          </Button>
        </div>
      )}
    </li>
  );
}

/** Settings > Agent worktrees */
export function WorktreeCleanupPanel() {
  const supported = useServerCapability('worktree-cleanup') !== false;
  const query = useWorktreeCleanups();
  const setMode = useSetMode();
  if (!supported)
    return (
      <Card>
        <CardHeader title="Worktree agentów" description="Ten serwer Hive5 nie obsługuje jeszcze sprzątania worktree po scaleniu PR. Poproś administratora o aktualizację serwera." />
      </Card>
    );
  const data = query.data;
  const pending = data?.cleanups.filter((c) => c.status === 'pending') ?? [];
  const history = data?.cleanups.filter((c) => c.status !== 'pending') ?? [];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Usuwaj worktree po scaleniu"
          description="Agent pracuje nad zadaniem w osobnym worktree na serwerze (gałąź hive/task-… albo hive/run-…). Gdy jego pull request zostanie scalony na GitHubie, worktree nie jest już potrzebne. Gałąź zawsze zostaje."
        />
        <div className="space-y-2 px-4 pb-4">
          {query.isLoading ? (
            <Spinner />
          ) : !data ? (
            <p className="text-sm text-muted">Nie udało się wczytać ustawienia.</p>
          ) : (
            <Field label="Po scaleniu PR" help={`${MODE_HELP[data.onMerge]}${data.canManage ? '' : ' Zmienia to administrator organizacji.'}`}>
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
          <p className="text-xs text-subtle">Działa z webhookiem GitHuba (Integracje → GitHub). Urządzenia sprzątają swoje worktree same po zakończeniu przebiegu.</p>
        </div>
      </Card>
      {data && (
        <Card>
          <CardHeader title="Worktree po scalonych PR" description={data.canManage ? 'Wszystkie w organizacji.' : 'Te, w których uruchamiałeś agenta.'} />
          <div className="px-4 pb-3">
            {pending.length + history.length === 0 ? (
              <p className="pb-2 text-sm text-muted">Na razie nic. Pojawią się tu worktree agentów, których PR został scalony.</p>
            ) : (
              <ul className="divide-y divide-border" aria-label="Worktree po scalonych PR">
                {[...pending, ...history].map((c) => (
                  <CleanupRow key={c.id} cleanup={c} />
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
