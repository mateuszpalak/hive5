import { Fragment, useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, CircleHelp, Workflow } from 'lucide-react';
import { errorMessage, isRunTerminal, type DiffLineRange, type FlowStepState, type ResultReview, type ReviewFlow, type ReviewFlowStep, type ReviewTalk } from '@hive/contracts';
import { Badge, Button, cn, toast, type BadgeTone } from '@/ui';
import { reviewFlowMessages } from './flow.messages';
import type { ReviewActions } from './KeyChanges';
import { AskForm, runLinkClass } from './Questions';
import { useAskFlow } from './talk-api';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewFlowMessages;

const TONES: Record<Exclude<FlowStepState, 'same'>, BadgeTone> = { new: 'success', changed: 'info', removed: 'danger' };

const rangesOf = (step: ReviewFlowStep): DiffLineRange[] => step.links.flatMap(({ path, at }) => (at ? [{ path, side: at.side, start: at.line, end: at.line }] : []));

function StepBox({ step, selected, controls, onSelect }: { step: ReviewFlowStep; selected: boolean; controls: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={selected}
      aria-controls={controls}
      onClick={onSelect}
      className={cn(
        'flex min-h-control-md w-full min-w-0 flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left text-sm hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:w-44',
        selected ? 'border-line-strong bg-selected' : 'border-line bg-bg',
      )}
      data-testid="flow-step"
    >
      <span className={cn('font-medium break-words', step.state === 'same' && 'text-muted', step.state === 'removed' && 'line-through')}>{step.title}</span>
      {step.note && <span className="text-small break-words text-muted">{step.note}</span>}
      {step.state !== 'same' && <Badge tone={TONES[step.state]}>{t(`state.${step.state}`)}</Badge>}
      {step.withoutChangedCode && <Badge tone="warning">{t('step.unprovenShort')}</Badge>}
    </button>
  );
}

function StepDetails({ step, id, actions, onClose }: { step: ReviewFlowStep; id: string; actions: ReviewActions; onClose: () => void }) {
  const [asking, setAsking] = useState(false);
  const ranges = rangesOf(step);
  const [range] = ranges;
  const questions = actions.talk.questions.filter((q) => ranges.some((r) => r.path === q.path && r.side === q.side && r.start === q.start));
  return (
    <div id={id} role="region" aria-label={step.title} className="space-y-3 border-t border-line px-4 py-3">
      <h3 className="text-sm font-medium">{step.title}</h3>
      {step.withoutChangedCode && <p className="text-sm">{t('step.unproven')}</p>}
      {step.state === 'same' && step.links.length === 0 && <p className="text-sm text-muted">{t('step.same')}</p>}
      {step.links.length > 0 && (
        <ul aria-label={t('step.code')} className="space-y-1">
          {step.links.map(({ path, at }, i) => (
            <li key={i}>
              <button
                type="button"
                aria-label={t('step.openFile', { path })}
                onClick={() => actions.onOpenFile(path)}
                className="min-h-control-sm text-left font-mono text-small break-all text-link underline-offset-2 hover:underline pointer-coarse:min-h-touch"
              >
                {at ? `${path}:${at.line}` : path}
              </button>
            </li>
          ))}
        </ul>
      )}
      {questions.map(actions.talk.render)}
      {asking && range ? (
        <AskForm range={range} onAsk={actions.talk.ask} onDone={() => setAsking(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {actions.talk.canAsk && range && (
            <Button size="sm" variant="outline" icon={<CircleHelp className="size-4" />} onClick={() => setAsking(true)}>
              {reviewTalkMessages.t('ask.button')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('step.close')}
          </Button>
        </div>
      )}
    </div>
  );
}

function Flow({ flow, actions }: { flow: ReviewFlow['flows'][number]; actions: ReviewActions }) {
  const [selected, setSelected] = useState<string | null>(null);
  const details = useId();
  const steps = new Map(flow.stages.flatMap((stage, i) => stage.map((step, j) => [`${i}.${j}`, step] as [string, ReviewFlowStep])));
  const step = selected === null ? undefined : steps.get(selected);
  return (
    <div className="rounded-xl border border-line">
      <h3 className="px-4 pt-3 text-sm font-medium">{flow.title}</h3>
      <ol className="flex flex-col gap-2 p-4 sm:flex-row sm:flex-wrap sm:items-center">
        {flow.stages.map((stage, i) => (
          <Fragment key={i}>
            {i > 0 && (
              <li aria-hidden className="flex justify-center text-subtle">
                <ArrowRight className="size-4 max-sm:rotate-90" />
              </li>
            )}
            <li className="flex min-w-0 flex-col gap-2">
              {stage.map((s, j) => {
                const id = `${i}.${j}`;
                return <StepBox key={id} step={s} controls={details} selected={selected === id} onSelect={() => setSelected(selected === id ? null : id)} />;
              })}
            </li>
          </Fragment>
        ))}
      </ol>
      {step && <StepDetails key={selected} step={step} id={details} actions={actions} onClose={() => setSelected(null)} />}
    </div>
  );
}

function AskForFlow({ review, asked }: { review: ResultReview; asked: ReviewTalk['flowAsked'] }) {
  const ask = useAskFlow(review.id, review.latestVersion);
  const agent = review.agentName;
  const running = asked !== null && !isRunTerminal(asked.status);
  const said = !asked ? 'none' : running ? 'waiting' : asked.status === 'succeeded' ? 'nothing' : 'stopped';
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line px-4 py-3 text-sm">
      <div role="status" className="min-w-0 flex-1 basis-64">
        <p className="flex flex-wrap gap-x-2">
          {t(said, { agent })}
          {asked && (
            <Link to="/agents/runs/$runId" params={{ runId: asked.runId }} className={runLinkClass}>
              {reviewTalkMessages.t('ask.open')}
            </Link>
          )}
        </p>
        {!running && <p className="text-muted">{t('askHint')}</p>}
      </div>
      {!running && (
        <Button
          size="sm"
          variant="outline"
          icon={<Workflow className="size-4" />}
          loading={ask.isPending}
          onClick={() => ask.mutate({ requestId: crypto.randomUUID() }, { onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }) })}
        >
          {t('ask')}
        </Button>
      )}
    </div>
  );
}

export function FlowChanges({ review, talk, canAsk, actions }: { review: ResultReview; talk: ReviewTalk; canAsk: boolean; actions: ReviewActions }) {
  const { flow, flowAsked } = talk;
  if (!flow && !canAsk) return null;
  return (
    <section aria-label={t('title')} className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">{t('title')}</h2>
        {flow && <p className="text-sm text-muted">{t('hint', { agent: flow.agentName })}</p>}
      </div>
      {flow ? flow.flows.map((f, i) => <Flow key={i} flow={f} actions={actions} />) : <AskForFlow review={review} asked={flowAsked} />}
    </section>
  );
}
