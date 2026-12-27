import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight, GitPullRequest } from 'lucide-react';
import { workflowTaskGateCardsResponseSchema, type Id, type WorkflowTaskGateCard } from '@hive/contracts';
import { api, useSession, useWsEvent, type TaskSlotProps } from '@/shell';
import { buttonClass, cn, Collapse } from '@/ui';
import { usePendingApprovals } from './api';
import { cardProgress } from './gate-logic';
import { GateRulesCard } from './GateRulesCard';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

export type { WorkflowTaskGateCard as TaskGateCard } from '@hive/contracts';

export function useTaskGateCards(taskId: Id) {
  const { org } = useSession();
  const qc = useQueryClient();
  const queryKey = ['workflows', 'task-gates', org.id, taskId] as const;
  const refresh = () => void qc.invalidateQueries({ queryKey });
  useWsEvent('workflow.gate.rules.changed', refresh);
  useWsEvent('workflow.approval.requested', refresh);
  useWsEvent('workflow.approval.decided', refresh);
  return useQuery({
    queryKey,
    queryFn: () => api.get(`/api/workflows/gates?taskId=${encodeURIComponent(taskId)}`, workflowTaskGateCardsResponseSchema).then((r) => r.gates),
    staleTime: 15_000,
  });
}

export function TaskGateRules({ taskId }: TaskSlotProps) {
  const q = useTaskGateCards(taskId);
  const gates = q.data ?? [];
  if (!gates.length) return null;
  return (
    <section className="border-t border-line pt-3" aria-label={t('approvalGates')}>
      <h3 className="mb-1 text-xs font-medium text-subtle">{t('approvalGates')}</h3>
      {gates.map((g) => (
        <TaskGate key={`${g.runId}:${g.nodeId}`} gate={g} />
      ))}
    </section>
  );
}

function TaskGate({ gate }: { gate: WorkflowTaskGateCard }) {
  const { met, total, failed } = cardProgress(gate.card);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? failed > 0;
  const rulesId = useId();
  const pending = usePendingApprovals();
  const mine = !!pending.data?.some((a) => a.runId === gate.runId && a.nodeId === gate.nodeId);
  return (
    <div>
      <div className="flex min-h-control-lg items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={rulesId}
          title={`${gate.workflowName} · ${gate.title}`}
          onClick={() => setToggled(!open)}
          className="flex min-h-control-lg min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-subtle transition-transform duration-(--motion-layout) ease-layout motion-reduce:transition-none', open && 'rotate-90')} />
          <span className="flex min-w-0 flex-1 flex-wrap gap-x-1.5">
            <span className="max-w-full truncate font-medium text-ink">{gate.title}</span>
            <span className="text-muted">{t('gate.progress', { met, total, requirements: t('gate.requirementsWord', { count: total }), metWord: t('gate.metWord', { count: met }) })}</span>
          </span>
        </button>
        <Link to="/workflows/runs/$runId" params={{ runId: gate.runId }} search={{ gate: gate.nodeId }} className={buttonClass({ size: 'sm' })}>
          {mine ? t('openAndDecide') : t('openTheRun')}
        </Link>
      </div>
      <Collapse id={rulesId} open={open}>
        <div className="pt-1 pb-2 [&_section>header]:hidden">
          <GateRulesCard card={gate.card} status="pending" compact />
          {gate.pullRequest && (
            <a
              href={`https://github.com/${gate.pullRequest.repo}/pull/${gate.pullRequest.number}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-control-sm items-center gap-1 text-xs text-muted hover:text-ink hover:underline"
            >
              <GitPullRequest className="size-3.5" aria-hidden /> PR {gate.pullRequest.repo}#{gate.pullRequest.number}
            </a>
          )}
        </div>
      </Collapse>
    </div>
  );
}
