import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitPullRequest, ShieldCheck } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { api, useSession, useWsEvent, type TaskSlotProps } from '@/shell';
import { GateRulesCard } from './GateRulesCard';
import type { GateCard } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

export interface TaskGateCard {
  runId: Id;
  nodeId: string;
  title: string;
  workflowName: string;
  card: GateCard;
  pullRequest?: { repo: string; number: number };
}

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
    queryFn: () => api.get<{ gates: TaskGateCard[] }>(`/api/workflows/gates?taskId=${encodeURIComponent(taskId)}`).then((r) => r.gates),
    staleTime: 15_000,
  });
}

export function TaskGateRules({ taskId }: TaskSlotProps) {
  const q = useTaskGateCards(taskId);
  const gates = q.data ?? [];
  if (!gates.length) return null;
  return (
    <section className="space-y-2" aria-label={t('approvalGates')}>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
        <ShieldCheck className="size-3.5" /> {t('approvalGates')}
      </h3>
      {gates.map((g) => (
        <div key={`${g.runId}:${g.nodeId}`} className="space-y-1.5">
          <Link to="/workflows/runs/$runId" params={{ runId: g.runId }} className="block truncate text-sm font-medium text-accent-hover hover:underline dark:text-accent">
            {g.workflowName} · {g.title}
          </Link>
          {g.pullRequest && (
            <a
              href={`https://github.com/${g.pullRequest.repo}/pull/${g.pullRequest.number}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg hover:underline"
            >
              <GitPullRequest className="size-3.5" /> PR {g.pullRequest.repo}#{g.pullRequest.number}
            </a>
          )}
          <GateRulesCard card={g.card} status="pending" compact />
        </div>
      ))}
    </section>
  );
}
