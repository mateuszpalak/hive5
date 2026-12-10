import type { KeyboardEvent } from 'react';
import { composerOptions } from '@/shell';
import type { MentionCandidate } from '../../mentions';
import type { SlashCommand } from '../../slash';
import type { ComposerMenus } from './use-composer-menus';

export interface ComposerKeysInput {
  menus: ComposerMenus;
  choose: (c: MentionCandidate) => void;
  chooseCommand: (c: SlashCommand) => void;
  onCancel: (() => void) | undefined;
  draftKey: string | null;
  stopping: boolean;
  onStop: (() => void) | undefined;
  submit: () => Promise<void>;
}

function navigate<T>(e: KeyboardEvent<HTMLTextAreaElement>, list: T[], menus: ComposerMenus, pick: (item: T) => void, dismiss: () => void): boolean {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    menus.setActiveIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length);
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    e.preventDefault();
    pick(list[menus.activeIdx] ?? list[0]!);
    return true;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    dismiss();
    return true;
  }
  return false;
}

export function composerKeyHandler({ menus, choose, chooseCommand, onCancel, draftKey, stopping, onStop, submit }: ComposerKeysInput) {
  return (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (menus.slashOpen && menus.slashOptions.length && navigate(e, menus.slashOptions, menus, chooseCommand, () => menus.setDismissedAt(-1))) return;
    if (menus.open && menus.options.length && navigate(e, menus.options, menus, choose, () => menus.setDismissedAt(menus.query!.start))) return;
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && draftKey && composerOptions.togglePlan(draftKey)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && stopping) {
      e.preventDefault();
      onStop!();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };
}
