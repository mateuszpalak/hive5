import type { CSSProperties, Dispatch, RefObject, SetStateAction } from 'react';
import { MessageSquareReply, MoreHorizontal, SmilePlus } from 'lucide-react';
import { Button, cn, Menu, type MenuItem } from '@/ui';
import { FeedbackButtons } from '../AgentFeedback';
import { chatComponentMessages } from '../messages';
import { EmojiPicker } from './EmojiPicker';
import { QUICK_REACTIONS } from './reactions';
import type { MessageRating } from './use-message-rating';
import type { ToolsAt } from './use-tools-placement';

const { t: tr } = chatComponentMessages;

export interface MessageToolsProps {
  toolsRef: RefObject<HTMLDivElement | null>;
  toolsAt: ToolsAt;
  picker: boolean;
  setPicker: Dispatch<SetStateAction<boolean>>;
  highlighted: boolean | undefined;
  rating: MessageRating;
  canWrite: boolean;
  react: (emoji: string) => void;
  onReply: (() => void) | null;
  menu: MenuItem[];
}

export function MessageTools({ toolsRef, toolsAt, picker, setPicker, highlighted, rating, canWrite, react, onReply, menu }: MessageToolsProps) {
  const { rateable } = rating;
  return (
    <div
      ref={toolsRef}
      data-chat-part="tools"
      data-placement={toolsAt.placement}
      style={{ '--chat-tools-offset': `${toolsAt.offset}px` } as CSSProperties}
      className={cn(
        'absolute -top-[1.375rem] -right-2 z-10 flex items-center gap-0.5 rounded-lg border border-line-strong bg-island p-0.5 shadow-float transition-opacity duration-150',
        'opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:hidden',
        (picker || highlighted || rating.improve) && 'opacity-100',
      )}
    >
      {rateable && <FeedbackButtons rating={rating.rating} onUp={rating.rateUp} onDown={rating.rateDown} />}
      {canWrite &&
        (rateable ? QUICK_REACTIONS.slice(1, 3) : QUICK_REACTIONS.slice(0, 3)).map((e) => (
          <button
            key={e}
            type="button"
            className="hidden size-control-sm place-items-center rounded-md text-sm hover:bg-hover sm:grid"
            onClick={() => react(e)}
            aria-label={tr('message.reaction', { emoji: e })}
          >
            {e}
          </button>
        ))}
      {canWrite && (
        <div className="relative">
          <Button variant="ghost" size="icon-sm" aria-label={tr('message.addReaction')} title={tr('message.addReaction')} onClick={() => setPicker((p) => !p)}>
            <SmilePlus className="size-4" />
          </Button>
          {picker && <EmojiPicker onPick={react} onClose={() => setPicker(false)} />}
        </div>
      )}
      {onReply && (
        <Button variant="ghost" size="icon-sm" aria-label={tr('message.replyInThread')} title={tr('message.replyInThread')} onClick={onReply}>
          <MessageSquareReply className="size-4" />
        </Button>
      )}
      <Menu
        align="end"
        items={menu}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="icon-sm" aria-label={tr('message.more')} title={tr('message.moreTitle')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
    </div>
  );
}
