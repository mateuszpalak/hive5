import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isHttpUrl, reviewViewOfStepOutput, type WorkflowNode } from '@hive/contracts';
import { ReviewFindingsPanel, useProviderNames } from '@/shell';
import { Button, cn, ExternalAnchor, Markdown } from '@/ui';
import { localizeLog } from '../meta';
import { workflowsMessages } from '../messages';
import type { RunDetail, RunStep } from '../types';
import { runPageMessages } from './run-page.messages';
import { outputFacts, readableResult, type OutputFact } from './step-output';

const { t: tr } = workflowsMessages;
const { t } = runPageMessages;

const SUMMARY = 'w-fit cursor-pointer rounded-sm py-1 text-small font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-honey';

function RawFold({ label, note, open, children }: { label: string; note?: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open}>
      <summary className={SUMMARY}>
        {label}
        {note && <span className="font-normal text-subtle"> · {note}</span>}
      </summary>
      <div className="mt-1.5">{children}</div>
    </details>
  );
}

export function JsonFold({ label, value }: { label: string; value: unknown }) {
  return (
    <RawFold label={label}>
      <pre className="overflow-x-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>
    </RawFold>
  );
}

function factText(value: OutputFact['value']): string {
  if (typeof value === 'boolean') return value ? t('yes') : t('no');
  return String(value);
}

function OutputFacts({ facts }: { facts: OutputFact[] }) {
  if (!facts.length) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
      {facts.map(({ name, value }) => (
        <div key={name} className="contents">
          <dt className="font-mono text-xs leading-5 text-muted">{name}</dt>
          <dd className="min-w-0 break-words">
            {typeof value === 'string' && isHttpUrl(value) ? (
              <ExternalAnchor href={value} className="text-link hover:underline">
                {value}
              </ExternalAnchor>
            ) : (
              factText(value)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const LONG_RESULT_LENGTH = 1200;
const LONG_RESULT_LINES = 16;

function ResultText({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > LONG_RESULT_LENGTH || text.split('\n').length > LONG_RESULT_LINES;
  return (
    <div className="card-quiet p-3 text-sm">
      <div className={cn(long && !all && 'max-h-64 overflow-hidden mask-b-from-70%')}>
        <Markdown>{text || tr('emptyMarkdown')}</Markdown>
      </div>
      {long && (
        <Button size="sm" variant="ghost" className="mt-1" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('showLess') : t('showAll')}
        </Button>
      )}
    </div>
  );
}

const HAS_READABLE_OUTPUT: ReadonlySet<WorkflowNode['kind']> = new Set(['agent', 'action', 'condition']);

export function StepResult({ kind, step }: { kind: WorkflowNode['kind']; step: RunStep }) {
  const providerNames = useProviderNames();
  if (!HAS_READABLE_OUTPUT.has(kind) || step.status === 'blocked' || step.status === 'running') return null;
  const review = kind === 'agent' && step.status === 'succeeded' ? reviewViewOfStepOutput(step.output) : null;
  const result = readableResult(step.output);
  if (review) {
    return (
      <>
        <ReviewFindingsPanel review={review} names={providerNames} />
        {result !== null && (
          <RawFold label={tr('fullReviewText')}>
            <div className="card-quiet p-3 text-sm">
              <Markdown>{result || tr('emptyMarkdown')}</Markdown>
            </div>
          </RawFold>
        )}
      </>
    );
  }
  return (
    <>
      {result !== null && <ResultText text={result} />}
      <OutputFacts facts={outputFacts(step.output)} />
    </>
  );
}

function StepLog({ step, startedAt }: { step: RunStep; startedAt: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step.log]);
  const lines = step.log.trim().split('\n').length;
  return (
    <RawFold label={t('stepLog')} note={t('logLines', { count: lines })} open={step.status === 'running'}>
      <pre ref={ref} className="max-h-72 overflow-y-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-fg scrollbar-thin">
        {localizeLog(step.log, step.startedAt ?? startedAt)}
      </pre>
    </RawFold>
  );
}

export function StepRaw({ step, run }: { step: RunStep; run: RunDetail['run'] }) {
  const hasOutput = step.output !== null && Object.keys(step.output).length > 0;
  const hasInput = Object.keys(step.input).length > 0;
  if (!hasOutput && !hasInput && !step.log) return null;
  return (
    <div className="space-y-0.5">
      {step.log && <StepLog step={step} startedAt={run.startedAt} />}
      {hasOutput && <JsonFold label={t('rawOutput')} value={step.output} />}
      {hasInput && <JsonFold label={t('rawInput')} value={step.input} />}
    </div>
  );
}
