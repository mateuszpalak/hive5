import { ChevronRight } from 'lucide-react';
import type { WorkflowNode } from '@hive/contracts';
import { useSession } from '@/shell';
import { Avatar, Badge, cn, ListGroup } from '@/ui';
import { deviceHoldOf, latestSteps, nodeSubtitle } from '../graph-utils';
import { formatDuration, NODE_KIND_META, STEP_STATUS_META, stepStatusMeta } from '../meta';
import type { Catalog, RunDetail, RunStep } from '../types';
import { orderedStepNodes } from './run-attention';
import { runMessages } from './run-messages';
import { runPageMessages } from './run-page.messages';
import { stepPayerFact } from './run-payer';
import { StepDetails, StepError } from './StepDetails';
import { useAgentNames } from './use-run-view';

const { t: rt } = runMessages;
const { t } = runPageMessages;

function whoOf(node: WorkflowNode, step: RunStep | undefined, agentNames: Map<string, string>): string {
  const ranBy = step?.output?.['agentName'];
  if (node.kind === 'agent') return typeof ranBy === 'string' ? ranBy : nodeSubtitle(node, { agents: agentNames });
  return NODE_KIND_META[node.kind].label;
}

function StepIcon({ node, who }: { node: WorkflowNode; who: string }) {
  if (node.kind === 'agent') {
    const slug = node.config['agentSlug'];
    return <Avatar kind="agent" name={who} slug={typeof slug === 'string' ? slug : null} size="sm" />;
  }
  const Icon = NODE_KIND_META[node.kind].icon;
  return (
    <span className="grid size-6.5 place-items-center rounded-sm bg-raised text-ink [&>svg]:size-3.5" aria-hidden>
      <Icon />
    </span>
  );
}

interface StepRowProps {
  detail: RunDetail;
  node: WorkflowNode;
  step: RunStep | undefined;
  who: string;
  catalog: Catalog | undefined;
  open: boolean;
  shownAbove: boolean;
  waitingForYou: boolean;
  onOpen: () => void;
}

function StepRow({ detail, node, step, who, catalog, open, shownAbove, waitingForYou, onOpen }: StepRowProps) {
  const { user } = useSession();
  const status = step ? stepStatusMeta(step.status, deviceHoldOf(step).deviceHold) : STEP_STATUS_META.pending;
  const payer = step?.status === 'skipped' ? null : stepPayerFact(detail.run, node, catalog, user.id);
  const label = node.label || NODE_KIND_META[node.kind].label;
  const facts = [
    { text: who, title: undefined },
    ...(payer ? [{ text: rt('paysInline', { name: payer.text }), title: payer.title }] : []),
    ...(step?.startedAt && step.status !== 'skipped' ? [{ text: formatDuration(step.startedAt, step.finishedAt), title: undefined }] : []),
    ...(step && step.attempt > 1 ? [{ text: t('attemptN', { n: step.attempt }), title: undefined }] : []),
  ];
  return (
    <li data-testid={`step-row-${node.id}`} data-status={step?.status ?? 'pending'}>
      <button
        type="button"
        aria-expanded={shownAbove ? undefined : open}
        title={shownAbove ? t('stepShownAbove') : undefined}
        onClick={onOpen}
        className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-honey sm:px-4"
      >
        <span className="shrink-0">
          <StepIcon node={node} who={who} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block text-sm font-medium break-words', step && step.status !== 'skipped' ? 'text-ink' : 'text-muted')}>{label}</span>
          <span className="flex flex-wrap text-small text-muted">
            {facts.map((f) => (
              <span key={f.text} title={f.title} className="not-last:after:mx-1.5 not-last:after:text-subtle not-last:after:content-['·']">
                {f.text}
              </span>
            ))}
          </span>
        </span>
        <Badge tone={waitingForYou ? 'waiting' : status.tone} className="shrink-0 whitespace-nowrap">
          {waitingForYou ? rt('waitingForYou') : status.label}
        </Badge>
        <ChevronRight className={cn('size-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-90', shownAbove && 'invisible')} aria-hidden />
      </button>
      {step?.error && !shownAbove && !open && (
        <div className="px-3 pb-2.5 sm:px-4 sm:pl-13.5">
          <StepError error={step.error} />
        </div>
      )}
      {open && (
        <div className="border-t border-line bg-bg px-3 py-3 sm:px-4 sm:pl-13.5">
          <StepDetails detail={detail} nodeId={node.id} catalog={catalog} heading={false} />
        </div>
      )}
    </li>
  );
}

interface StepListProps {
  detail: RunDetail;
  catalog: Catalog | undefined;
  openStep: string | null;
  attention: ReadonlySet<string>;
  waitingForYou: ReadonlySet<string>;
  onToggle: (nodeId: string) => void;
}

export function StepList({ detail, catalog, openStep, attention, waitingForYou, onToggle }: StepListProps) {
  const agentNames = useAgentNames(catalog);
  const latest = latestSteps(detail.run.steps);
  return (
    <ListGroup>
      {orderedStepNodes(detail.graph).map((node) => (
        <StepRow
          key={node.id}
          detail={detail}
          node={node}
          step={latest[node.id]}
          who={whoOf(node, latest[node.id], agentNames)}
          catalog={catalog}
          open={openStep === node.id && !attention.has(node.id)}
          shownAbove={attention.has(node.id)}
          waitingForYou={waitingForYou.has(node.id)}
          onOpen={() => onToggle(node.id)}
        />
      ))}
    </ListGroup>
  );
}
