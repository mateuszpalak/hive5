import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitPullRequest, ShieldCheck } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { api, useSession, useWsEvent, type TaskSlotProps } from '@/shell';
import { GateRulesCard } from './GateRulesCard';
import type { GateCard } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

/** Open gates of workflow runs linked to a task — GET /api/workflows/gates?taskId= */
export interface TaskGateCard {
  runId: Id;
  nodeId: string;
  title: string;
  workflowName: string;
  card: GateCard;
  /** the GitHub pull request whose CI the gate checks */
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

/**
 * Task page slot (`task.panel`, PLAN §15.1 p.12): the rules card of every open gate of the task's
 * workflow runs and — for a task linked to a GitHub pull request — of every gate that checks that
 * PR. The gate stays blocked until its card is green. Nothing when there is none.
 */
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
