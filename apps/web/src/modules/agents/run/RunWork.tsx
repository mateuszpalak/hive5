import { useMemo, type ReactNode } from 'react';
import { isRunActive, runMessage, type AgentActivityRow, type AgentRunDetails, type RunStatus } from '@hive/contracts';
import { ModuleSlot, useSession } from '@/shell';
import { Avatar, Markdown, Spinner } from '@/ui';
import { ActivityView } from '../ActivityView';
import { RunDecisions } from '../agent-decisions';
import { ApprovalCard } from '../ApprovalCard';
import { ContinuationNote } from '../continue-run';
import { RunPlans } from '../plan-first';
import { RunCodeReview } from '../review/CodeReview';
import { runMessages } from '../run.messages';
import { toolsByRow } from '../tool-data';
import { RunToolRefusals } from '../tool-refusals';
import type { TranscriptItem } from '../transcript';
import type { AgentApproval } from '../types';
import { approvalAnchor, ERROR_ANCHOR, errorFitsTheBar, PLANS_ANCHOR } from './NextStep';
import { Item } from './transcript-items';

const { t } = runMessages;

interface RunWorkProps {
  run: AgentRunDetails;
  status: RunStatus;
  approvals: AgentApproval[];
  rows: AgentActivityRow[];
  loading: boolean;
  items: TranscriptItem[];
  pending: Map<string, AgentApproval>;
  children: ReactNode;
}

function FirstMessage({ run }: { run: AgentRunDetails }) {
  const { user } = useSession();
  const text = runMessage(run);
  if (!text) return null;
  const mine = run.actingUserId === user.id;
  return (
    <div className="flex items-start gap-3" data-testid="run-first-message">
      <Avatar name={mine ? user.name : t('user')} src={mine ? user.avatarUrl : null} size="sm" />
      <div className="min-w-0 flex-1 rounded-xl bg-fill px-4 py-3">
        <Markdown>{text}</Markdown>
      </div>
    </div>
  );
}

export function RunWork({ run, status, approvals, rows, loading, items, pending, children }: RunWorkProps) {
  const active = isRunActive(status);
  const tools = useMemo(() => toolsByRow(rows, items), [rows, items]);
  const lastTextKey = items.findLast((i) => i.kind === 'text')?.key ?? null;
  const texts = items.filter((i) => i.kind === 'text' && (i.streaming || i.key === lastTextKey));
  const streaming = texts.some((i) => i.kind === 'text' && i.streaming);
  const steps = texts.length > 0 && rows.at(-1)?.verb === 'replied' ? rows.slice(0, -1) : rows;
  return (
    <>
      <ContinuationNote run={run} />
      <FirstMessage run={run} />
      {(steps.length > 0 || texts.length === 0) && <ActivityView rows={steps} tools={tools} loading={loading} />}
      <div id={PLANS_ANCHOR} className="empty:hidden">
        <RunPlans runId={run.id} planFirst={run.planPhase != null} />
      </div>
      {texts.map((item) => (
        <Item key={item.key} item={item} pending={pending} />
      ))}
      {active &&
        approvals.map((a) => (
          <div key={a.id} id={approvalAnchor(a.id)}>
            <ApprovalCard approval={a} compact />
          </div>
        ))}
      {active && !streaming && status !== 'blocked' && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" />
          {status === 'running' ? t('page.working') : t('page.queued')}
        </p>
      )}
      <RunToolRefusals runId={run.id} runActive={active} />
      <RunDecisions runId={run.id} />
      <RunCodeReview run={{ ...run, status }} />
      {run.error && !active && !errorFitsTheBar(run.error) && (
        <div id={ERROR_ANCHOR}>
          <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={pending} />
        </div>
      )}
      <ModuleSlot name="run.panel" props={{ runId: run.id, className: '' }} />
      {children}
    </>
  );
}
