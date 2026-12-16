import { useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CircleSlash, ExternalLink } from 'lucide-react';
import { approveAndFinishResponseSchema, runToolRefusalsResponseSchema, TOOL_APPROVAL_REFUSE_AFTER_MS, type Id, type ToolRefusal, errorMessage } from '@hive/contracts';
import { api, useServerCapability, useSession, useWsEvent } from '@/shell';
import { Badge, Button, toast } from '@/ui';
import { relativeTime } from './format';
import { toolRefusalMessages } from './tool-refusals.messages';

const { t } = toolRefusalMessages;

const refusalKeys = { run: (runId: Id) => ['agents', 'tool-refusals', runId] as const };

function useRunToolRefusals(runId: Id) {
  const supported = useServerCapability('decide-and-report') !== false;
  return useQuery({
    queryKey: refusalKeys.run(runId),
    enabled: supported,
    queryFn: async () => (await api.get(`/api/agents/runs/${runId}/tool-refusals`, runToolRefusalsResponseSchema)).refusals,
    staleTime: 30_000,
  });
}

export function RunToolRefusals({ runId, runActive }: { runId: Id; runActive: boolean }) {
  const q = useRunToolRefusals(runId);
  const qc = useQueryClient();
  useWsEvent('agent.approval.decided', (p) => {
    if (p.approval.runId === runId) void qc.invalidateQueries({ queryKey: refusalKeys.run(runId) });
  });
  const refusals = q.data ?? [];
  if (!refusals.length) return null;
  return (
    <section className="space-y-2 rounded-xl border border-border bg-surface p-3 sm:p-4" aria-labelledby={`refusals-${runId}`}>
      <h2 id={`refusals-${runId}`} className="flex items-center gap-2 text-sm font-semibold">
        <CircleSlash className="size-4 shrink-0 text-muted" aria-hidden />
        {t('title')}
      </h2>
      <p className="text-xs text-muted">{t('help', { minutes: Math.round(TOOL_APPROVAL_REFUSE_AFTER_MS / 60_000) })}</p>
      <ul className="space-y-2">
        {refusals.map((r) => (
          <RefusalRow key={r.id} refusal={r} runActive={runActive} />
        ))}
      </ul>
    </section>
  );
}

function RefusalRow({ refusal, runActive }: { refusal: ToolRefusal; runActive: boolean }) {
  const { user, hasRole } = useSession();
  const qc = useQueryClient();
  const requestId = useRef(`finish-${refusal.id}-${Math.random().toString(36).slice(2, 12)}`);
  const finish = useMutation({
    mutationFn: () => api.post(`/api/agents/tool-refusals/${refusal.id}/finish`, { requestId: requestId.current }, approveAndFinishResponseSchema),
    onSuccess: () => {
      toast.success(t('finishDone'));
      void qc.invalidateQueries({ queryKey: refusalKeys.run(refusal.runId) });
    },
    onError: (err) => toast.error(t('finishFailed'), { description: errorMessage(err) }),
  });
  const canFinish = refusal.principalId === user.id || hasRole('admin');
  const done = refusal.finish;
  const who = done?.by ? (done.by.id === user.id ? t('you') : done.by.name) : t('someone');
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="warning">{t('chip')}</Badge>
        <span className="ml-auto text-xs text-subtle">
          {t('waited', { minutes: Math.round(refusal.waitedMs / 60_000) })} · {relativeTime(refusal.refusedAt)}
        </span>
      </div>
      <p className="font-medium [overflow-wrap:anywhere]">{refusal.title}</p>
      {done ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <Check className="size-3.5 shrink-0" aria-hidden />
          <span>
            {t('finishedBy', { who })} · {done.usedAt ? t('used') : t('notUsed')}
          </span>
          {done.runId && (
            <Link to="/agents/runs/$runId" params={{ runId: done.runId }} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
              {t('openRun')}
              <ExternalLink className="size-3" aria-hidden />
            </Link>
          )}
        </p>
      ) : (
        canFinish && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={runActive} loading={finish.isPending} onClick={() => finish.mutate()} title={t('finishHelp')}>
              {t('finish')}
            </Button>
            <span className="text-xs text-muted">{runActive ? t('runActive') : t('finishHelp')}</span>
          </div>
        )
      )}
    </li>
  );
}
