import { MoreHorizontal } from 'lucide-react';
import { Button, type MenuItem } from '@/ui';
import { FeedbackButtons } from '../AgentFeedback';
import { MessageActionsSheet } from '../MessageActionsSheet';
import { chatComponentMessages } from '../messages';
import { EMOJIS, QUICK_REACTIONS } from './reactions';
import type { MessageRating } from './use-message-rating';

const { t: tr } = chatComponentMessages;

export interface TouchActionsProps {
  sheet: boolean;
  setSheet: (open: boolean) => void;
  summary: string;
  canWrite: boolean;
  rating: MessageRating;
  myReactions: string[];
  react: (emoji: string) => void;
  items: MenuItem[];
}

export function TouchActions({ sheet, setSheet, summary, canWrite, rating, myReactions, react, items }: TouchActionsProps) {
  const { rateable } = rating;
  return (
    <>
      <div className="absolute top-1 right-3 hidden pointer-coarse:block">
        <div className="sr-only focus-within:not-sr-only">
          <Button variant="outline" size="icon-sm" className="bg-surface shadow-sm" aria-haspopup="dialog" aria-expanded={sheet} aria-label={tr('message.actions')} onClick={() => setSheet(true)}>
            <MoreHorizontal className="size-4" />
          </Button>
        </div>
      </div>
      <MessageActionsSheet
        open={sheet}
        onClose={() => setSheet(false)}
        summary={summary}
        quickReactions={canWrite ? QUICK_REACTIONS.filter((e) => !(rateable && e === '👍')) : []}
        allReactions={EMOJIS}
        mine={myReactions}
        onReact={react}
        lead={
          rateable ? (
            <FeedbackButtons
              rating={rating.rating}
              onUp={() => {
                setSheet(false);
                rating.rateUp();
              }}
              onDown={() => {
                setSheet(false);
                rating.rateDown();
              }}
            />
          ) : undefined
        }
        items={items}
      />
    </>
  );
}
