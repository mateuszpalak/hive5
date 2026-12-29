import { useId, useState } from 'react';
import { errorMessage, type DecideReviewRule, type ResultReview, type ReviewRuleProposal } from '@hive/contracts';
import { Button, Input, toast } from '@/ui';
import { reviewPageMessages } from './page.messages';
import { useDecideRule } from './talk-api';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewTalkMessages;

export function RuleProposal({ review, proposal }: { review: ResultReview; proposal: ReviewRuleProposal }) {
  const { reason, times } = proposal;
  const agent = review.agentName;
  const [text, setText] = useState(() => t(`rule.text.${reason}`));
  const decide = useDecideRule(review.id, review.latestVersion);
  const id = useId();
  const send = (input: DecideReviewRule) =>
    decide.mutate(input, {
      onSuccess: ({ saved }) => saved && toast.success(t(`rule.${saved}`, { agent })),
      onError: (err) => toast.error(t('rule.failed'), { description: errorMessage(err) }),
    });
  return (
    <section aria-label={t('rule.title')} className="space-y-3 rounded-xl border border-line p-4" data-testid="rule-proposal">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{t('rule.title')}</h2>
        <p className="text-sm text-muted">{t('rule.why', { agent, count: times, reason: reviewPageMessages.t(`reason.${reason}`) })}</p>
      </div>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send({ decision: 'save', reason, text: text.trim() });
        }}
      >
        <label htmlFor={id} className="block text-sm font-medium">
          {t('rule.label', { agent })}
        </label>
        <Input id={id} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="outline" loading={decide.isPending} disabled={!text.trim()}>
            {t('rule.save')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => send({ decision: 'dismiss', reason })}>
            {t('rule.later')}
          </Button>
        </div>
      </form>
    </section>
  );
}
