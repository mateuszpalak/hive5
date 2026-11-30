import { useRef, type ReactNode } from 'react';
import { cn } from '@/ui';
import { openProfileCard, useProfileCard, type ProfileTarget } from './store';
import { profileMessages } from './messages';

export interface ProfileTriggerProps {
  target: ProfileTarget;
  /** whose profile it is: read out as "Profile: <name>" */
  name: string;
  children: ReactNode;
  className?: string;
  /** visible text already says who it is (name buttons): keep the screen-reader name to the text */
  labelled?: boolean;
  /**
   * a second trigger for the same person right next to a focusable one (the avatar beside the name):
   * mouse only — out of the tab order and hidden from screen readers, so nothing is announced twice
   */
  pointerOnly?: boolean;
}

/**
 * Makes a name or an avatar open the profile card of a person or an agent (`ProfileCardHost`).
 * Renders a plain button, so it must not sit inside another button or link.
 */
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
