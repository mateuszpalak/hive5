import { useEffect, useRef, useState } from 'react';
import { ModuleSlot, prefersReducedMotion, slotEntries } from '@/shell';
import { workflowsMessages } from '../messages';
import { DeployChecks } from '../deploy-check/DeployChecks';
import { PullRequests } from '../pull-request/PullRequests';
import type { Catalog, RunDetail } from '../types';
import type { AttentionItem } from './run-attention';
import { runPageMessages } from './run-page.messages';
import { RunArtifacts } from './RunArtifacts';
import { RunNow } from './RunNow';
import { endMessage, latestResultStep } from './step-output';
import { StepList } from './StepList';
import { JsonFold, StepResult } from './StepOutput';

const { t: tr } = workflowsMessages;
const { t } = runPageMessages;

const LINKED_ROW_MARGIN = 8;
const HEADING = 'text-sm font-semibold text-ink';

function RunResult({ detail }: { detail: RunDetail }) {
  const step = latestResultStep(detail);
  const message = endMessage(detail);
  const from = step && (detail.graph.nodes.find((n) => n.id === step.nodeId)?.label || step.nodeId);
  return (
    <section className="space-y-2.5" data-testid="run-result">
      <h2 className={HEADING}>{detail.run.status === 'succeeded' ? t('result') : t('resultSoFar')}</h2>
      {message && <p className="text-sm whitespace-pre-wrap">{message}</p>}
      {step && (
        <div className="space-y-1.5">
          <h3 className="text-small text-muted">{t('resultFrom', { step: from ?? '' })}</h3>
          <StepResult key={step.id} kind="agent" step={step} />
        </div>
      )}
      {!step && !message && detail.artifacts.length === 0 && <p className="text-sm text-muted">{t('noResult')}</p>}
      <RunArtifacts detail={detail} />
    </section>
  );
}

function AgentDecisions({ run }: { run: RunDetail['run'] }) {
  if (!(run.longFlow || run.revisionOf) || !slotEntries('workflow.run.decisions').length) return null;
  return (
    <section className="space-y-2.5">
      <h2 className={HEADING}>{tr('agentDecisions')}</h2>
      <ModuleSlot name="workflow.run.decisions" props={{ workflowRunId: run.id, flowId: run.flowId ?? run.id }} />
    </section>
  );
}

interface RunOverviewProps {
  detail: RunDetail;
  catalog: Catalog | undefined;
  items: AttentionItem[];
  waitingForYou: ReadonlySet<string>;
  linkedNode: string | undefined;
}

export function RunOverview({ detail, catalog, items, waitingForYou, linkedNode }: RunOverviewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [focusNode, setFocusNode] = useState<string | null>(() => (linkedNode && items.some((i) => i.node.id === linkedNode) ? linkedNode : null));
  const [openStep, setOpenStep] = useState<string | null>(linkedNode ?? null);
  const focus = items.find((i) => i.node.id === focusNode) ?? items[0];
  const focusedId = focus?.node.id ?? null;
  useEffect(() => setFocusNode(focusedId), [focusedId]);
  const linkedRow = useRef(openStep && !items.some((i) => i.node.id === openStep) ? openStep : null);
  useEffect(() => {
    const view = scroller.current;
    const row = view && linkedRow.current ? view.querySelector(`[data-testid="step-row-${CSS.escape(linkedRow.current)}"]`) : null;
    if (view && row) view.scrollTo({ top: view.scrollTop + row.getBoundingClientRect().top - view.getBoundingClientRect().top - LINKED_ROW_MARGIN });
  }, []);
  const budgetWaits = items.some((i) => i.kind === 'budget');
  const showAtTop = (nodeId: string) => {
    setFocusNode(nodeId);
    scroller.current?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  const attention = new Set(items.map((i) => i.node.id));
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-4xl space-y-7 px-4 pt-4 pb-6 sm:px-6">
        <RunNow detail={detail} catalog={catalog} items={items} focus={focus} onFocus={showAtTop} />
        <PullRequests source={{ runId: detail.run.id }} className="space-y-2.5" heading={HEADING} />
        <DeployChecks source={{ runId: detail.run.id }} className="space-y-2.5" heading={HEADING} />
        {budgetWaits && <AgentDecisions run={detail.run} />}
        <RunResult detail={detail} />
        <section className="space-y-2.5">
          <h2 className={HEADING} title={t('stepsHint')}>
            {t('steps')}
          </h2>
          <StepList
            detail={detail}
            catalog={catalog}
            openStep={openStep}
            attention={attention}
            waitingForYou={waitingForYou}
            onToggle={(nodeId) => (attention.has(nodeId) ? showAtTop(nodeId) : setOpenStep(openStep === nodeId ? null : nodeId))}
          />
        </section>
        {!budgetWaits && <AgentDecisions run={detail.run} />}
        {Object.keys(detail.run.context).length > 0 && <JsonFold label={t('rawContext')} value={detail.run.context} />}
      </div>
    </div>
  );
}
