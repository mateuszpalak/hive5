import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import type { EvidencePack, Id, TaskCost } from '@hive/contracts';
import { markdownToPlain, type TaskSlotProps } from '@/shell';
import { useRunDetail } from '../api';
import { useEvidencePack } from '../evidence/api';
import { summaryParts } from '../evidence/EvidencePack';
import { formatCost } from '../results-logic';
import { endMessage, latestResultStep, readableResult } from '../run/step-output';
import { useTaskProgress } from './api';
import { taskStageMessages } from './messages';

const { t } = taskStageMessages;

const EXCERPT_CHARS = 600;
const LINK = 'inline-flex min-h-control-sm items-center text-sm text-link hover:underline';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5 border-t border-line pt-3" aria-label={title}>
      <h3 className="text-xs font-medium text-subtle">{title}</h3>
      {children}
    </section>
  );
}

function RunResult({ runId }: { runId: Id }) {
  const { data: detail } = useRunDetail(runId);
  if (!detail || detail.restricted) return null;
  const step = latestResultStep(detail);
  const text = endMessage(detail) ?? (step && readableResult(step.output));
  const from = step && !endMessage(detail) ? detail.graph.nodes.find((n) => n.id === step.nodeId)?.label || step.nodeId : null;
  const documents = detail.artifacts.filter((a) => !a.docId);
  if (!text && !documents.length) return null;
  return (
    <Section title={detail.run.status === 'succeeded' ? t('result') : t('resultSoFar')}>
      {text && <p className="line-clamp-4 text-sm break-words">{markdownToPlain(text).slice(0, EXCERPT_CHARS)}</p>}
      {from && <p className="text-xs text-muted">{t('resultFrom', { step: from })}</p>}
      {documents.length > 0 && (
        <ul aria-label={t('documents')}>
          {documents.map((a) => (
            <li key={a.id} className="flex min-w-0">
              <Link to="/workflows/runs/$runId" params={{ runId }} className={LINK}>
                <span className="truncate">{a.title || a.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const hasNoEvidence = ({ summary, removed, unmatched }: EvidencePack) => summary.total === 0 && removed.length === 0 && unmatched.length === 0;

const hasNoCost = ({ costUsd, partial, hiddenRuns }: TaskCost) => costUsd === 0 && !partial && hiddenRuns === 0;

function RunEvidence({ runId }: { runId: Id }) {
  const { data: pack } = useEvidencePack(runId);
  if (!pack || hasNoEvidence(pack)) return null;
  return (
    <Section title={t('evidence')}>
      <Link to="/workflows/runs/$runId" params={{ runId }} className={LINK}>
        {summaryParts(pack).join(' · ')}
      </Link>
    </Section>
  );
}

function Cost({ cost }: { cost: TaskCost }) {
  return (
    <Section title={t('cost')}>
      <p className="text-sm tabular-nums">{formatCost(cost.costUsd, cost.partial)}</p>
      {cost.hiddenRuns > 0 && <p className="text-xs text-muted">{t('hiddenRuns', { count: cost.hiddenRuns })}</p>}
    </Section>
  );
}

export function TaskResult({ taskId }: TaskSlotProps) {
  const { data: progress } = useTaskProgress(taskId);
  if (!progress) return null;
  const { run, cost } = progress;
  return (
    <>
      {run.readable && <RunResult key={run.id} runId={run.id} />}
      {run.readable && <RunEvidence key={`evidence-${run.id}`} runId={run.id} />}
      {cost && !hasNoCost(cost) && <Cost cost={cost} />}
    </>
  );
}
