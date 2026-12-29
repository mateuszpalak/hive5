import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, Check } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';
import { Dialog, type DialogProps } from './Dialog';
import { uiMessages } from './messages';

export interface WizardStep<T extends string = string> {
  id: T;
  label: string;
  title?: ReactNode;
  description?: ReactNode;
  optional?: boolean;
  valid?: boolean;
}

export interface WizardProps<T extends string = string> {
  steps: readonly WizardStep<T>[];
  current: T;
  onStep: (id: T) => void;
  onFinish: () => void;
  onNext?: () => void;
  onSkip?: () => void;
  nextLabel?: string;
  finishLabel?: string;
  busy?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

export type WizardDialogProps<T extends string = string> = WizardProps<T> & Pick<DialogProps, 'open' | 'onClose' | 'title' | 'size' | 'persistent'>;

const CONTINUING_INPUTS = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]), [data-wizard-heading]';

function wizardMoves<T extends string>({ steps, current, onStep, onFinish, onNext, onSkip, busy = false }: Omit<WizardProps<T>, 'children'>) {
  const index = Math.max(
    0,
    steps.findIndex((s) => s.id === current),
  );
  const step = steps[index];
  const following = steps[index + 1];
  const previous = steps[index - 1];
  const canContinue = !busy && step?.valid !== false;
  const forward = () => (following ? onStep(following.id) : onFinish());
  return {
    index,
    step,
    last: !following,
    canContinue,
    next: () => canContinue && (following && onNext ? onNext() : forward()),
    skip: () => !busy && (onSkip ?? forward)(),
    back: previous && (() => !busy && onStep(previous.id)),
  };
}

function WizardProgress<T extends string>({ steps, index, busy, onStep }: { steps: readonly WizardStep<T>[]; index: number; busy: boolean; onStep: (id: T) => void }) {
  const { t } = uiMessages;
  return (
    <>
      <div className="space-y-2 sm:hidden" aria-hidden>
        <p className="text-small text-muted">{t('wizard.position', { current: index + 1, total: steps.length, label: steps[index]?.label ?? '' })}</p>
        <div className="flex gap-1">
          {steps.map((s, i) => (
            <span key={s.id} className={cn('h-1 flex-1 rounded-full', i <= index ? 'bg-ink' : 'bg-line-strong')} />
          ))}
        </div>
      </div>
      <ol aria-label={t('wizard.steps')} className="flex flex-wrap items-center gap-1.5 max-sm:sr-only">
        {steps.map((s, i) => {
          const done = i < index;
          const active = i === index;
          const passedOver = s.optional && s.valid === false;
          const content = (
            <>
              <span aria-hidden className={cn('font-mono text-xs', done && !passedOver ? 'text-done' : active ? 'text-ink' : 'text-subtle')}>
                {done && !passedOver ? <Check className="size-3" strokeWidth={2.5} /> : i + 1}
              </span>
              {s.label}
              {done && <span className="sr-only">, {passedOver ? t('wizard.skipped') : t('wizard.done')}</span>}
            </>
          );
          const shape = 'inline-flex h-control-sm items-center gap-1.5 rounded-full border px-2.5 text-small whitespace-nowrap';
          return (
            <li key={s.id} className="flex items-center gap-1.5">
              {done ? (
                <button type="button" disabled={busy} onClick={() => onStep(s.id)} className={cn(shape, 'border-line text-ink hover:bg-selected max-sm:hidden')}>
                  {content}
                </button>
              ) : (
                <span aria-current={active ? 'step' : undefined} className={cn(shape, active ? 'border-line-strong bg-selected font-medium text-ink' : 'border-line text-muted')}>
                  {content}
                </span>
              )}
              {i < steps.length - 1 && <span aria-hidden className="h-px w-3 bg-line-strong" />}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function WizardBody<T extends string>({ heading: Heading, ...props }: WizardProps<T> & { heading: 'h2' | 'h3' }) {
  const { steps, onStep, busy = false, children } = props;
  const { index, step, next } = wizardMoves(props);
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step?.id);
  useEffect(() => {
    if (shownStep.current === step?.id) return;
    shownStep.current = step?.id;
    heading.current?.focus();
  }, [step?.id]);
  const continueOnEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || e.repeat || e.defaultPrevented || e.nativeEvent.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target) || !target.matches(CONTINUING_INPUTS) || target.closest('form')) return;
    e.preventDefault();
    next();
  };
  return (
    <div className="space-y-5" onKeyDown={continueOnEnter} data-wizard-step={step?.id}>
      <WizardProgress steps={steps} index={index} busy={busy} onStep={onStep} />
      <div className="space-y-1">
        <Heading ref={heading} tabIndex={-1} data-wizard-heading className="text-base font-semibold text-ink outline-none">
          {step?.title ?? step?.label}
        </Heading>
        {step?.description && <p className="text-sm text-pretty text-muted">{step.description}</p>}
      </div>
      {children}
    </div>
  );
}

function WizardFooter<T extends string>(props: Omit<WizardProps<T>, 'children'>) {
  const { nextLabel, finishLabel, busy = false, actions } = props;
  const { step, last, canContinue, next, skip, back } = wizardMoves(props);
  const { t } = uiMessages;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {back && (
        <Button variant="ghost" icon={<ArrowLeft className="size-4" />} disabled={busy} onClick={back}>
          {t('wizard.back')}
        </Button>
      )}
      {actions}
      <div className="ml-auto flex items-center gap-2">
        {step?.optional && !last && (
          <Button variant="ghost" disabled={busy} onClick={skip}>
            {t('wizard.skip')}
          </Button>
        )}
        <Button variant="primary" loading={busy} disabled={!canContinue} onClick={next}>
          {last ? (finishLabel ?? t('wizard.finish')) : (nextLabel ?? t('wizard.next'))}
        </Button>
      </div>
    </div>
  );
}

export function Wizard<T extends string>(props: WizardProps<T>) {
  return (
    <div className="space-y-6">
      <WizardBody {...props} heading="h2" />
      <div className="border-t border-line pt-4">
        <WizardFooter {...props} />
      </div>
    </div>
  );
}

export function WizardDialog<T extends string>({ open, onClose, title, size = 'lg', persistent = false, ...wizard }: WizardDialogProps<T>) {
  return (
    <Dialog open={open} onClose={onClose} title={title} size={size} persistent={persistent} footer={<WizardFooter {...wizard} />}>
      <div className="min-h-[36rem] sm:min-h-[27.5rem]">
        <WizardBody {...wizard} heading="h3" />
      </div>
    </Dialog>
  );
}
