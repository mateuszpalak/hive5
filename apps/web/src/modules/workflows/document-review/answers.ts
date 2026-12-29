import type { DocumentQuestion } from '@hive/contracts';
import { documentReviewMessages } from './messages';

const { t } = documentReviewMessages;

export type Answer = { kind: 'option'; index: number } | { kind: 'other'; text: string };
export type Answers = Readonly<Record<string, Answer>>;

export function chosenAnswer(question: DocumentQuestion, answers: Answers): Answer | null {
  const own = answers[question.key];
  if (own) return own;
  const index = question.options.findIndex((o) => o.suggested);
  return index < 0 ? null : { kind: 'option', index };
}

function answerText(question: DocumentQuestion, answers: Answers): string | null {
  const answer = chosenAnswer(question, answers);
  if (!answer) return null;
  return (answer.kind === 'other' ? answer.text.trim() : question.options[answer.index]?.text) || null;
}

export function countUnanswered(questions: readonly DocumentQuestion[], answers: Answers): number {
  return questions.filter((q) => answerText(q, answers) === null).length;
}

export function hasOwnAnswer(answers: Answers): boolean {
  return Object.values(answers).some((a) => a.kind === 'option' || a.text.trim().length > 0);
}

export function commentWithAnswers(questions: readonly DocumentQuestion[], answers: Answers, comment: string): string {
  if (!questions.length) return comment;
  const lines = questions.map((q) => {
    const answer = answerText(q, answers);
    const title = [q.id, q.text].filter(Boolean).join(' ');
    return `${title}\n${answer === null ? t('comment.none') : t('comment.answer', { answer })}`;
  });
  return [comment, [t('comment.title'), ...lines].join('\n\n')].filter(Boolean).join('\n\n');
}
