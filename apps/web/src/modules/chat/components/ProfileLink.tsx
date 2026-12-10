import type { ReactNode } from 'react';
import type { ProfileTarget } from '@/shell';
import { cn } from '@/ui';
import { isPlainClick, profileHref, showChatProfile, useChatProfile } from '../profile-panel';
import { chatComponentMessages } from './messages';

export interface ChatProfileLinkProps {
  target: ProfileTarget;
  name: string;
  children: ReactNode;
  className?: string;
  labelled?: boolean;
  pointerOnly?: boolean;
  onOpen?: () => void;
}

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
      onAuxClick={(e) => e.stopPropagation()}
      className={cn('cursor-pointer rounded-md text-left no-underline', className)}
    >
      {children}
    </a>
  );
}
