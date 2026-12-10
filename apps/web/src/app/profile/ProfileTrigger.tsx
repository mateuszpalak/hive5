import { useRef, type ReactNode } from 'react';
import { cn } from '@/ui';
import { openProfileCard, useProfileCard, type ProfileTarget } from './store';
import { profileMessages } from './messages';

export interface ProfileTriggerProps {
  target: ProfileTarget;
  name: string;
  children: ReactNode;
  className?: string;
  labelled?: boolean;
  pointerOnly?: boolean;
}

export function ProfileTrigger({ target, name, children, className, labelled = false, pointerOnly = false }: ProfileTriggerProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const card = useProfileCard();
  const expanded = Boolean(card && ref.current && card.anchor === ref.current);
  return (
    <button
      ref={ref}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      {...(labelled ? {} : { 'aria-label': profileMessages.t('trigger', { name }) })}
      {...(pointerOnly ? { tabIndex: -1, 'aria-hidden': true } : {})}
      data-profile-trigger=""
      onClick={(e) => {
        e.stopPropagation();
        openProfileCard(target, e.currentTarget);
      }}
      className={cn('cursor-pointer rounded-md text-left', className)}
    >
      {children}
    </button>
  );
}
