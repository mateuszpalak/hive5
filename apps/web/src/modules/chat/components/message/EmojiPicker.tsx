import { useEffect, useRef } from 'react';
import { chatComponentMessages } from '../messages';
import { EMOJIS } from './reactions';

const { t: tr } = chatComponentMessages;

export function EmojiPicker({ onPick, onClose }: { onPick: (e: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={tr('message.pickReaction')}
      className="absolute top-full right-0 z-30 mt-1 grid w-64 animate-pop-in grid-cols-8 gap-0.5 rounded-xl border border-border bg-surface p-1.5 shadow-pop"
    >
      {EMOJIS.map((e) => (
        <button
          key={e}
          type="button"
          onClick={() => {
            onPick(e);
            onClose();
          }}
          className="grid size-7 place-items-center rounded-md text-lg hover:bg-surface-2"
        >
          {e}
        </button>
      ))}
    </div>
  );
}
