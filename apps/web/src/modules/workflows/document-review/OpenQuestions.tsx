import { useId } from 'react';
import type { DocumentQuestion } from '@hive/contracts';
import { Badge, cn, Textarea } from '@/ui';
import { chosenAnswer, type Answer, type Answers } from './answers';
import { documentReviewMessages } from './messages';

const { t } = documentReviewMessages;

const ANSWER_MAX = 1000;
const OPTION = 'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm pointer-coarse:min-h-touch';

function Option({ name, checked, disabled, onPick, children }: { name: string; checked: boolean; disabled: boolean; onPick: () => void; children: React.ReactNode }) {
  return (
    <label className={cn(OPTION, checked ? 'border-line-strong bg-selected' : 'border-line', !disabled && 'cursor-pointer hover:border-line-strong')}>
      <input type="radio" name={name} className="mt-0.5 size-4 shrink-0 accent-accent" checked={checked} disabled={disabled} onChange={onPick} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">{children}</span>
    </label>
  );
}

function Question({ question, answers, disabled, onAnswer }: { question: DocumentQuestion; answers: Answers; disabled: boolean; onAnswer: (answer: Answer) => void }) {
  const name = useId();
  const answer = chosenAnswer(question, answers);
  const free = question.options.length === 0;
  const other = answer?.kind === 'other' ? answer.text : '';
  return (
    <li className="rounded-xl border border-line p-4" data-testid="open-question">
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1 text-sm font-medium [overflow-wrap:anywhere]">
          {question.id && <span className="mr-1.5 font-mono text-xs font-normal text-muted">{question.id}</span>}
          {question.text}
        </legend>
        {question.why && <p className="text-sm [overflow-wrap:anywhere] text-muted">{question.why}</p>}
        {question.options.map((option, index) => (
          <Option key={index} name={name} checked={answer?.kind === 'option' && answer.index === index} disabled={disabled} onPick={() => onAnswer({ kind: 'option', index })}>
            {option.text}
            {option.suggested && <Badge tone="neutral">{t('questions.suggested')}</Badge>}
          </Option>
        ))}
        {!free && (
          <Option name={name} checked={answer?.kind === 'other'} disabled={disabled} onPick={() => onAnswer({ kind: 'other', text: '' })}>
            {t('questions.other')}
          </Option>
        )}
        {(free || answer?.kind === 'other') && (
          <Textarea
            aria-label={t('questions.answerTo', { question: question.text })}
            placeholder={t('questions.answer')}
            rows={2}
            maxLength={ANSWER_MAX}
            disabled={disabled}
            value={other}
            onChange={(e) => onAnswer({ kind: 'other', text: e.target.value })}
          />
        )}
      </fieldset>
    </li>
  );
}

export function OpenQuestions({
  questions,
  more,
  answers,
  disabled,
  onAnswer,
}: {
  questions: readonly DocumentQuestion[];
  more: number;
  answers: Answers;
  disabled: boolean;
  onAnswer: (key: string, answer: Answer) => void;
}) {
  if (!questions.length) return null;
  return (
    <section aria-label={t('questions.title')} className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-base font-semibold">{t('questions.title')}</h3>
        <span className="text-sm text-muted">{t('questions.count', { count: questions.length })}</span>
      </div>
      {!disabled && <p className="text-sm text-muted">{t('questions.hint')}</p>}
      <ol className="space-y-2">
        {questions.map((question) => (
          <Question key={question.key} question={question} answers={answers} disabled={disabled} onAnswer={(answer) => onAnswer(question.key, answer)} />
        ))}
      </ol>
      {more > 0 && <p className="text-sm text-muted">{t('questions.more', { count: more })}</p>}
    </section>
  );
}
