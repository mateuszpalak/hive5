import { useState, type ReactNode } from 'react';
import type { Id } from '@hive/contracts';
import { ErrorState, Skeleton } from '@/ui';
import type { Approval } from '../types';
import { useDocumentReview } from './api';
import { commentWithAnswers, countUnanswered, hasOwnAnswer, type Answer, type Answers } from './answers';
import { HowWeKnow, WhatChanged, WholeDocument } from './DocumentReview';
import { documentReviewMessages } from './messages';
import { OpenQuestions } from './OpenQuestions';

const { t } = documentReviewMessages;

export interface GateAnswers {
  ready: boolean;
  ownAnswer: boolean;
  unanswered: number;
  withAnswers: (comment: string) => string;
}

export interface GateDocument {
  answers: GateAnswers;
  view: (mayAnswer: boolean) => ReactNode;
}

interface AnswersOfVersion {
  artifactId: Id;
  answers: Answers;
}

export function useGateDocument(approval: Approval, current: boolean): GateDocument {
  const open = current && approval.status === 'pending' && approval.requiredArtifacts.length > 0;
  const { data: review, isPending, isError, error, refetch } = useDocumentReview(approval.runId, approval.nodeId, open);
  const [given, setGiven] = useState<AnswersOfVersion | null>(null);
  const answers: Answers = review && given?.artifactId === review.artifactId ? given.answers : {};
  const questions = (open && review?.questions) || [];
  const setAnswer = (key: string, answer: Answer) => review && setGiven({ artifactId: review.artifactId, answers: { ...answers, [key]: answer } });

  const view = (mayAnswer: boolean) => {
    if (!open) return null;
    if (isPending) return <Skeleton className="h-32" />;
    if (isError) return <ErrorState title={t('loadFailed')} error={error} onRetry={() => void refetch()} />;
    if (!review) return null;
    return (
      <section aria-label={t('title')} className="space-y-5 border-b border-line pb-4" data-testid="document-review">
        <OpenQuestions questions={review.questions} more={review.moreQuestions} answers={answers} disabled={!mayAnswer} onAnswer={setAnswer} />
        <WhatChanged since={review.since} />
        <HowWeKnow criteria={review.criteria} />
        <WholeDocument review={review} />
      </section>
    );
  };

  return {
    answers: {
      ready: !open || !isPending,
      ownAnswer: hasOwnAnswer(answers),
      unanswered: countUnanswered(questions, answers),
      withAnswers: (comment) => commentWithAnswers(questions, answers, comment),
    },
    view,
  };
}
