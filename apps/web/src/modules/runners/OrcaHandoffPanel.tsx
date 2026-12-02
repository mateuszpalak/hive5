import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal, Wallet } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type CreateOrcaHandoffBody, type Id, type OrcaHandoff, type OrcaHandoffDevice, type OrcaHandoffOptions, type OrcaHandoffsResponse } from '@hive/contracts';
import { api, useFeature, useServerCapability, useSession, useWsEvent, type TaskSlotProps } from '@/shell';
import { Badge, Button, Dialog, Field, Select, Spinner, Switch, Textarea, toast, type BadgeTone } from '@/ui';
import { orcaHandoffMessages } from './orca-handoff.messages';

const { t } = orcaHandoffMessages;

const handoffKeys = {
  task: (orgId: Id, taskId: Id) => ['runners', 'orca-handoffs', orgId, taskId] as const,
  options: (deviceId: Id) => ['runners', 'orca-options', deviceId] as const,
};

/** the task's handoffs, the caller's devices and the dialog's draft; polled while one is open */
export function useOrcaHandoffs(taskId: Id, enabled: boolean) {
  const { org } = useSession();
  const qc = useQueryClient();
  const queryKey = handoffKeys.task(org.id, taskId);
  // the result lands as a comment on the task: refresh the handoff's chip with it
  useWsEvent('task.comment.created', (p) => {
    if (p.taskId === taskId) void qc.invalidateQueries({ queryKey });
  });
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey }));
  return useQuery({
    queryKey,
    enabled,
    queryFn: () => api.get<OrcaHandoffsResponse>(`/api/runners/orca/handoffs?taskId=${encodeURIComponent(taskId)}`),
    refetchInterval: (q) => (q.state.data?.handoffs.some((h) => h.status === 'open') ? 30_000 : false),
  });
}

/** the chip of a handoff: amber only when the agent waits for the person in Orca (D15) */
export function handoffChip(h: Pick<OrcaHandoff, 'status' | 'agentState'>): { tone: BadgeTone; label: string } {
  switch (h.status) {
    case 'returned':
      return { tone: 'success', label: t('status.returned') };
    case 'dismissed':
      return { tone: 'neutral', label: t('status.dismissed') };
    case 'expired':
      return { tone: 'neutral', label: t('status.expired') };
    default:
      return h.agentState === 'blocked' ? { tone: 'waiting', label: t('status.blocked') } : { tone: 'info', label: t('status.working') };
  }
}

/**
 * The Orca repository to preselect: the one whose remote is the task's GitHub repository
 * (`github.com/<owner>/<name>`), else Orca's only repository; otherwise none, so the person picks
 * it (a worktree is never created in a repository nobody chose).
 */
export function preferredRepo(repos: OrcaHandoffOptions['repos'], githubRepo: string | null): string {
  const want = githubRepo ? `github.com/${githubRepo}`.toLowerCase() : null;
  const match = want ? repos.find((r) => r.remote?.toLowerCase() === want) : undefined;
  return match?.id ?? (repos.length === 1 ? repos[0]!.id : '');
}

/**
 * Task page slot (`task.panel`, PLQ-546, D54): "Open in Orca". Only with the experimental `orca`
 * feature on and a server that knows the handoff. A person hands the task to an Orca agent on their
 * own computer, outside Hive5 billing; the agent's answer comes back as a comment on the task.
 */
export function OrcaHandoffPanel({ taskId }: TaskSlotProps) {
  const featureOn = useFeature(PREVIEW_FEATURE_IDS.orca);
  const serverSupports = useServerCapability('orca-handoff') === true;
  const q = useOrcaHandoffs(taskId, featureOn && serverSupports);
  const [open, setOpen] = useState(false);
  const { user } = useSession();
  const qc = useQueryClient();
  const data = q.data;
  const stop = useMutation({
    mutationFn: (id: Id) => api.delete<{ handoff: OrcaHandoff }>(`/api/runners/orca/handoffs/${id}`),
    onSuccess: () => {
      toast.success(t('stopped'));
      void qc.invalidateQueries({ queryKey: ['runners', 'orca-handoffs'] });
    },
    onError: (err) => toast.error(t('stopFailed'), { description: (err as Error).message }),
  });
  if (!featureOn || !serverSupports || !data?.enabled) return null;

  const usable = data.devices.filter((d) => d.online && d.supported);
  const outdated = data.devices.find((d) => d.online && !d.supported);
  return (
    <section className="space-y-2" aria-label={t('title')}>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
        <SquareTerminal className="size-3.5" /> {t('title')}
      </h3>
      {data.handoffs.length > 0 && (
        <ul className="space-y-1.5">
          {data.handoffs.map((h) => {
            const chip = handoffChip(h);
            return (
              <li key={h.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-fg">{h.worktreeName ?? h.branch ?? h.repoName}</span>
                  <span className="block truncate text-xs text-subtle">{t('on', { agent: h.agent, repo: h.repoName || '?', device: h.deviceName ?? '?' })}</span>
                </span>
                <Badge tone={chip.tone}>{chip.label}</Badge>
                {h.status === 'open' && h.userId === user.id && (
                  <Button variant="ghost" size="sm" loading={stop.isPending && stop.variables === h.id} onClick={() => stop.mutate(h.id)}>
                    {t('stop')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" icon={<SquareTerminal className="size-4" />} disabled={usable.length === 0} onClick={() => setOpen(true)}>
          {t('open')}
        </Button>
        <span className="flex items-center gap-1 text-xs text-muted">
          <Wallet className="size-3.5 shrink-0" aria-hidden /> {t('billing')}
        </span>
      </div>
      {usable.length === 0 && <p className="text-xs text-subtle">{outdated ? t('deviceOld', { device: outdated.name }) : t('noDevice')}</p>}
      {open && data.draft && <OrcaHandoffDialog taskId={taskId} devices={usable} draft={data.draft} onClose={() => setOpen(false)} />}
    </section>
  );
}

function OrcaHandoffDialog({ taskId, devices, draft, onClose }: { taskId: Id; devices: OrcaHandoffDevice[]; draft: NonNullable<OrcaHandoffsResponse['draft']>; onClose: () => void }) {
  const qc = useQueryClient();
  const [deviceId, setDeviceId] = useState<Id>(devices[0]?.id ?? '');
  const [repoId, setRepoId] = useState('');
  const [agent, setAgent] = useState('');
  const [prompt, setPrompt] = useState(draft.prompt);
  const [linkLinear, setLinkLinear] = useState(true);
  const device = devices.find((d) => d.id === deviceId);
  const options = useQuery({
    queryKey: handoffKeys.options(deviceId),
    enabled: !!deviceId,
    queryFn: () => api.get<OrcaHandoffOptions>(`/api/runners/orca/devices/${deviceId}/options`),
    staleTime: 30_000,
    retry: false,
  });
  const repos = useMemo(() => options.data?.repos ?? [], [options.data]);
  const agents = useMemo(() => options.data?.agents ?? [], [options.data]);
  // preselect once the device answered (and again for another device)
  useEffect(() => {
    setRepoId(preferredRepo(repos, draft.githubRepo));
    setAgent((agents.find((a) => a.default) ?? agents[0])?.id ?? '');
  }, [repos, agents, draft.githubRepo]);

  const create = useMutation({
    mutationFn: (body: CreateOrcaHandoffBody) => api.post<{ handoff: OrcaHandoff }>('/api/runners/orca/handoffs', body),
    onSuccess: ({ handoff }) => {
      toast.success(t('dialog.done', { worktree: handoff.worktreeName ?? handoff.branch ?? handoff.repoName }));
      void qc.invalidateQueries({ queryKey: ['runners', 'orca-handoffs'] });
      onClose();
    },
    onError: (err) => toast.error(t('dialog.failed'), { description: (err as Error).message }),
  });
  const repo = repos.find((r) => r.id === repoId);
  const ready = !!device && !!repo && !!agent && prompt.trim().length > 0;
  const submit = () => {
    if (!ready) return;
    create.mutate({ taskId, deviceId, repoId, repoName: repo.name, agent, prompt: prompt.trim(), linkLinear: !!draft.linearIssue && linkLinear, outsideBilling: true });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('dialog.title')}
      description={t('dialog.description')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('dialog.cancel')}
          </Button>
          <Button variant="primary" icon={<SquareTerminal className="size-4" />} disabled={!ready} loading={create.isPending} onClick={submit}>
            {t('dialog.submit')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {devices.length > 1 && (
          <Field label={t('dialog.device')}>
            {(p) => (
              <Select {...p} value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {options.isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> {t('dialog.loading', { device: device?.name ?? '' })}
          </p>
        ) : options.error ? (
          <p className="text-sm text-danger">{(options.error as Error).message}</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('dialog.repo')} error={repos.length === 0 ? t('dialog.repoNone') : undefined}>
              {(p) => (
                <Select {...p} value={repoId} onChange={(e) => setRepoId(e.target.value)} disabled={repos.length === 0}>
                  {!repoId && (
                    <option value="" disabled>
                      {t('dialog.repoPick')}
                    </option>
                  )}
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('dialog.agent')}>
              {(p) => (
                <Select {...p} value={agent} onChange={(e) => setAgent(e.target.value)} disabled={agents.length === 0}>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        )}
        <Field label={t('dialog.prompt')}>{(p) => <Textarea {...p} rows={7} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}</Field>
        {draft.linearIssue && (
          <label className="flex min-h-control-md items-center gap-3 text-sm text-fg">
            <Switch checked={linkLinear} onChange={setLinkLinear} label={t('dialog.linear', { issue: draft.linearIssue })} />
            {t('dialog.linear', { issue: draft.linearIssue })}
          </label>
        )}
        <div className="flex gap-2.5 rounded-xl border border-border bg-surface-2 px-3 py-2.5 text-sm" role="note">
          <Wallet className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <div className="space-y-0.5">
            <p className="font-semibold text-fg">{t('dialog.billingTitle')}</p>
            <p className="text-muted">{t('dialog.billingBody')}</p>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
