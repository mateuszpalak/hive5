import { parsePayerBlock, parseRunnerHold, providerLabel, type Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ListGroup, ListRow } from '@/ui';
import { decisionStepView } from '../DecisionBox';
import { gateSummary } from '../gate-decision';
import { deviceHoldOf } from '../graph-utils';
import { stepStatusMeta } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail } from '../types';
import { payerBlockedMessages } from './payer-blocked.messages';
import { runProgress, type AttentionItem } from './run-attention';
import { runPageMessages } from './run-page.messages';
import { StepDetails, StepError } from './StepDetails';

const { t: tr } = workflowsMessages;
const { t } = runPageMessages;

const itemTitle = (item: AttentionItem) => item.approval?.title || item.node.label || item.node.id;

function headline(detail: RunDetail, focus: AttentionItem | undefined): string {
  if (focus) return t(`head.${focus.kind}.${focus.mine ? 'mine' : 'other'}`, { step: itemTitle(focus) });
  const { status } = detail.run;
  if (status === 'succeeded' || status === 'cancelled') return t(`head.${status}`);
  if (status === 'failed') return t('head.runFailed');
  const { running } = runProgress(detail);
  if (running.length > 1) return t('head.runningMany', { count: running.length });
  return running[0] ? t('head.running', { step: running[0].label || running[0].id }) : t('head.starting');
}

function attentionReason(item: AttentionItem, memberName: (id: Id) => string, viewerId: Id): string | null {
  const { step, approval } = item;
  switch (item.kind) {
    case 'gate':
      return approval ? [gateSummary(approval, memberName, viewerId).waiting, gateSummary(approval, memberName, viewerId).progress].filter(Boolean).join(' · ') || null : null;
    case 'decision':
      return decisionStepView(step.output)?.question || null;
    case 'review':
      return step.review?.reason ?? null;
    case 'failed':
      return step.error;
    case 'device': {
      const hold = parseRunnerHold(step.output?.['runnerHold']);
      if (!hold) return null;
      return hold.state === 'waiting' ? tr('runnerHold.waitingShort') : tr(`runnerHold.${hold.reason}`);
    }
    case 'payer': {
      const block = parsePayerBlock(step.output);
      if (!block) return null;
      const provider = providerLabel(block.provider);
      return item.mine ? payerBlockedMessages.t(`mine.${block.fix}`, { provider }) : payerBlockedMessages.t(`other.${block.fix}`, { provider, name: memberName(block.payerId ?? '') });
    }
    case 'human_task':
    case 'budget':
    case 'waiting':
      return null;
  }
}

function Progress({ detail }: { detail: RunDetail }) {
  const { done, skipped, total } = runProgress(detail);
  return (
    <>
      <p className="text-small text-muted">
        {t('progress', { done, total })}
        {skipped > 0 && ` · ${t('skippedCount', { count: skipped })}`}
      </p>
      <span aria-hidden className="mt-2 block h-1 max-w-72 overflow-hidden rounded-full bg-raised" data-testid="run-progress">
        <span className="wf-segment-fill block h-full origin-left rounded-full bg-muted" style={{ transform: `scaleX(${total ? (done + skipped) / total : 0})` }} />
      </span>
    </>
  );
}

interface RunNowProps {
  detail: RunDetail;
  catalog: Catalog | undefined;
  items: AttentionItem[];
  focus: AttentionItem | undefined;
  onFocus: (nodeId: string) => void;
}

export function RunNow({ detail, catalog, items, focus, onFocus }: RunNowProps) {
  const { user } = useSession();
  const { run } = detail;
  const memberName = (id: Id) => catalog?.members.find((m) => m.id === id)?.name ?? payerBlockedMessages.t('unknownPerson');
  const others = items.filter((i) => i !== focus);
  const runErrorShownByStep = items.some((i) => i.step.error && run.error?.includes(i.step.error));
  return (
    <section aria-label={t('now')} data-testid="run-now" className="space-y-3">
      <div className="space-y-0.5" aria-live="polite">
        <h2 className="text-lg font-semibold break-words">{headline(detail, focus)}</h2>
        <Progress detail={detail} />
      </div>
      {run.error && !runErrorShownByStep && <StepError error={run.error} />}
      {focus && <StepDetails key={focus.step.id} detail={detail} nodeId={focus.node.id} catalog={catalog} heading={false} />}
      {others.length > 0 && (
        <ListGroup label={t('alsoWaiting')}>
          {others.map((item) => {
            const status = stepStatusMeta(item.step.status, deviceHoldOf(item.step).deviceHold);
            const reason = attentionReason(item, memberName, user.id);
            return (
              <ListRow
                key={item.node.id}
                title={itemTitle(item)}
                description={reason && <span className="whitespace-normal">{reason}</span>}
                meta={<Badge tone={status.tone}>{status.label}</Badge>}
                actionsVisible
                actions={
                  <Button size="sm" variant="secondary" aria-label={`${t('show')}: ${itemTitle(item)}`} onClick={() => onFocus(item.node.id)}>
                    {t('show')}
                  </Button>
                }
              />
            );
          })}
        </ListGroup>
      )}
    </section>
  );
}
