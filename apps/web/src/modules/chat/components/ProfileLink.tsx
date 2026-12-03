import type { ReactNode } from 'react';
import type { ProfileTarget } from '@/shell';
import { cn } from '@/ui';
import { isPlainClick, profileHref, showChatProfile, useChatProfile } from '../profile-panel';
import { chatComponentMessages } from './messages';

export interface ChatProfileLinkProps {
  target: ProfileTarget;
  /** whose profile it is: read out as "Profile: <name>" */
  name: string;
  children: ReactNode;
  className?: string;
  /** visible text already says who it is (names, mentions): keep the accessible name to the text */
  labelled?: boolean;
  /** a second link for the same person right next to a focusable one (the avatar beside the name): mouse only */
  pointerOnly?: boolean;
  /** called after a plain click opened the profile */
  onOpen?: () => void;
}

/**
 * A name, avatar or @mention in chat (PLQ-463). A plain click shows the profile in a dialog over the
 * conversation (`ChatProfileDialog`, D61); Cmd/Ctrl-click, Shift-click
 * and middle click keep the link's own behaviour: the full profile page in a new view.
 */
export function ChatProfileLink({ target, name, children, className, labelled = false, pointerOnly = false, onOpen }: ChatProfileLinkProps) {
  const shown = useChatProfile();
  const current = shown?.target.kind === target.kind && shown.target.id === target.id;
  return (
    <a
      href={profileHref(target)}
      {...(labelled ? {} : { 'aria-label': chatComponentMessages.t('profileOf', { name }) })}
      {...(pointerOnly ? { tabIndex: -1, 'aria-hidden': true } : {})}
      {...(current ? { 'data-current': '' } : {})}
      data-profile-trigger=""
      onClick={(e) => {
        e.stopPropagation();
        if (!isPlainClick(e)) return;
        e.preventDefault();
        showChatProfile(target, e.currentTarget);
        onOpen?.();
      }}
      // middle click opens the link natively; don't let it bubble into the message row
      onAuxClick={(e) => e.stopPropagation()}
      className={cn('cursor-pointer rounded-md text-left no-underline', className)}
    >
      {children}
    </a>
  );
}
