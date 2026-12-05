import { useState } from 'react';
import { CheckCircle2, Signpost } from 'lucide-react';
import type { Id, JsonObject } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, cn, Input, toast } from '@/ui';
import { useChooseOption } from './api';
import { workflowsMessages } from './messages';
import type { RunDetail, RunStep } from './types';

const { t: tr } = workflowsMessages;

/** PLQ-561 (D57): a decision point's step output, read for the run page (agent output is data). */
export interface DecisionStepView {
  question: string;
  options: { key: string; label: string }[];
  mode: 'ask' | 'decide_and_report';
  waiting: boolean;
  recommendation: { key: string; reason: string; irreversible: boolean } | null;
  choice: { key: string; by: 'agent' | 'person'; name: string | null; reason: string | null; comment: string | null } | null;
  agentName: string | null;
  /** PLQ-561 part 6: a revision run took another option here (the original run's choice) */
  previousChoice: string | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function decisionStepView(output: JsonObject | null | undefined): DecisionStepView | null {
  if (!output) return null;
  const options = Array.isArray(output['options'])
    ? output['options'].flatMap((o) => {
        const x = obj(o);
        return x && str(x['key']) && str(x['label']) ? [{ key: str(x['key']), label: str(x['label']) }] : [];
      })
    : [];
  if (options.length === 0) return null;
  const rec = obj(output['recommendation']);
  const choiceKey = str(output['choice']);
  const by = output['decidedBy'] === 'agent' ? 'agent' : 'person';
  return {
    question: str(output['question']),
    options,
    mode: output['mode'] === 'decide_and_report' ? 'decide_and_report' : 'ask',
    waiting: output['waiting'] === true && !choiceKey,
    recommendation: rec && str(rec['key']) ? { key: str(rec['key']), reason: str(rec['reason']), irreversible: rec['impact'] === 'irreversible' } : null,
    choice: choiceKey
      ? {
          key: choiceKey,
          by,
          name: by === 'agent' ? str(output['agentName']) || null : str(output['decidedByName']) || null,
          reason: by === 'agent' ? str(output['reason']) || null : null,
          comment: str(output['comment']) || null,
        }
      : null,
    agentName: str(output['agentName']) || null,
    previousChoice: str(output['previousChoice']) || null,
  };
}

export function DecisionBox({ runId, nodeId, step, run, current }: { runId: Id; nodeId: string; step: RunStep; run: RunDetail['run']; current: boolean }) {
  const { user, hasRole } = useSession();
  const choose = useChooseOption(runId);
  const [picked, setPicked] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const view = decisionStepView(step.output);
  if (!view) return null;
  const mayChoose = hasRole('admin') || (run.startedBy.kind === 'user' && run.startedBy.id === user.id);
  const canChoose = current && step.status === 'blocked' && view.waiting && run.status !== 'cancelled';
  const submit = async () => {
    if (!picked) return;
    try {
      await choose.mutateAsync({ nodeId, key: picked, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(tr('decisionBox.chosen'));
      setPicked(null);
      setComment('');
    } catch (err) {
      toast.error(tr('couldNotSaveTheDecision'), { description: (err as Error).message });
    }
  };
  return (
    // the quiet card (D70): pending and decided differ by chips and text, never by a fill
    <section className="card-quiet space-y-3 p-3" data-testid="decision-box">
      <div className="flex flex-wrap items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <Signpost />
        </span>
        <span className="min-w-0 flex-1 font-medium">{tr('decisionBox.title')}</span>
        {canChoose && <Badge tone="waiting">{tr('decisionBox.waiting')}</Badge>}
      </div>
      {view.question && <p className="text-sm whitespace-pre-wrap">{view.question}</p>}
      <ul className="space-y-1.5" aria-label={tr('decision.options')}>
        {view.options.map((o) => {
          const isChoice = view.choice?.key === o.key;
          const isRec = view.recommendation?.key === o.key;
          const selectable = canChoose && mayChoose;
          return (
            <li key={o.key}>
              <button
                type="button"
                disabled={!selectable}
                aria-pressed={selectable ? picked === o.key : undefined}
                onClick={() => setPicked(o.key)}
                className={cn(
                  'flex min-h-control-md w-full items-center gap-2 rounded-lg border border-border-faint px-3 py-2 text-left text-sm',
                  selectable && 'hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring',
                  picked === o.key && 'ring-2 ring-accent',
                )}
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-fill font-mono text-xs font-semibold">{o.key}</span>
                <span className="min-w-0 flex-1">{o.label}</span>
                {isRec && <Badge>{tr('decisionBox.recommended')}</Badge>}
                {isChoice && (
                  <Badge tone="success">
                    <CheckCircle2 className="size-3" aria-hidden />
                    {tr('decisionBox.choice')}
                  </Badge>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {view.choice?.by === 'agent' && (
        <div className="space-y-1 rounded-lg bg-fill p-2.5 text-sm">
          <p className="font-medium">{tr('decisionBox.agentChose', { agent: view.choice.name ?? tr('decisionBox.theAgent'), key: view.choice.key })}</p>
          {view.choice.reason && <p className="whitespace-pre-wrap text-muted">{view.choice.reason}</p>}
        </div>
      )}
      {view.choice?.by === 'person' && (
        <p className="text-sm text-muted">
          {tr('decisionBox.personChose', { name: view.choice.name ?? tr('decisionBox.someone'), key: view.choice.key })}
          {view.choice.comment ? `: ${view.choice.comment}` : ''}
        </p>
      )}
      {view.previousChoice && <p className="text-xs text-muted">{tr('decisionBox.revised', { from: view.previousChoice })}</p>}
      {view.choice?.by === 'agent' && current && <p className="text-xs text-muted">{tr('decisionBox.changeHint')}</p>}
      {!view.choice && view.recommendation && (
        <div className="space-y-1 rounded-lg bg-fill p-2.5 text-sm">
          <p className="font-medium">{tr('decisionBox.agentRecommends', { agent: view.agentName ?? tr('decisionBox.theAgent'), key: view.recommendation.key })}</p>
          {view.recommendation.reason && <p className="whitespace-pre-wrap text-muted">{view.recommendation.reason}</p>}
          {view.recommendation.irreversible && <p className="text-xs text-muted">{tr('decisionBox.irreversible')}</p>}
        </div>
      )}
      {canChoose &&
        (mayChoose ? (
          <div className="space-y-2 border-t border-border-faint pt-3">
            <Input aria-label={tr('comment')} placeholder={tr('commentOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
            <div className="flex justify-end">
              <Button size="sm" variant="primary" disabled={!picked} loading={choose.isPending} onClick={() => void submit()}>
                {picked ? tr('decisionBox.chooseKey', { key: picked }) : tr('decisionBox.pickOne')}
              </Button>
            </div>
            <p className="text-xs text-muted">{tr('decisionBox.notAGate')}</p>
          </div>
        ) : (
          <p className="text-xs text-muted">{tr('decisionBox.whoChooses')}</p>
        ))}
    </section>
  );
}
