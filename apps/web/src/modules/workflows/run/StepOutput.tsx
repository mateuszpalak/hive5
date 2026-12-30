import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isHttpUrl, reviewViewOfStepOutput, type WorkflowNode } from '@hive/contracts';
import { ReviewFindingsPanel, useProviderNames } from '@/shell';
import { Button, cn, Disclosure, ExternalAnchor, Markdown } from '@/ui';
import { localizeLog } from '../meta';
import { workflowsMessages } from '../messages';
import type { RunDetail, RunStep } from '../types';
import { runPageMessages } from './run-page.messages';
import { outputFacts, readableResult, type OutputFact } from './step-output';

const { t: tr } = workflowsMessages;
const { t } = runPageMessages;

const SUMMARY = 'w-fit cursor-pointer rounded-sm py-1 text-small font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-honey';

function RawFold({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details>
      <summary className={SUMMARY}>{label}</summary>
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

const RAW_BLOCK = 'max-h-72 overflow-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-fg scrollbar-thin';

function RawPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-small text-muted">{title}</h4>
      {children}
    </div>
  );
}

function StepLog({ step, startedAt }: { step: RunStep; startedAt: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step.log]);
  return (
    <pre ref={ref} className={RAW_BLOCK}>
      {localizeLog(step.log, step.startedAt ?? startedAt)}
    </pre>
  );
}

const hasFields = (value: object | null) => value !== null && Object.keys(value).length > 0;

export function StepTechnicalDetails({ step, run }: { step: RunStep; run: RunDetail['run'] }) {
  const hasOutput = hasFields(step.output);
  const hasInput = hasFields(step.input);
  if (!hasOutput && !hasInput && !step.log) return null;
  const lines = step.log ? step.log.trim().split('\n').length : 0;
  return (
    <Disclosure key={step.id} title={t('technicalDetails')} trailing={lines > 0 && t('logLines', { count: lines })} defaultOpen={step.status === 'running' && lines > 0}>
      <div className="space-y-3">
        {step.log && (
          <RawPart title={t('stepLog')}>
            <StepLog step={step} startedAt={run.startedAt} />
          </RawPart>
        )}
        {hasOutput && (
          <RawPart title={t('rawOutput')}>
            <pre className={RAW_BLOCK}>{JSON.stringify(step.output, null, 2)}</pre>
          </RawPart>
        )}
        {hasInput && (
          <RawPart title={t('rawInput')}>
            <pre className={RAW_BLOCK}>{JSON.stringify(step.input, null, 2)}</pre>
          </RawPart>
        )}
      </div>
    </Disclosure>
  );
}
