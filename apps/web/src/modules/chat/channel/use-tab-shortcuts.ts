import { useEffect, useRef } from 'react';
import type { ChatConversationSummary, Id } from '@hive/contracts';
import { detectMac, isModalOpen, matchesShortcut } from '@/shell';
import { CLOSE_TAB_KEYS, NEW_TAB_KEYS } from '../components/ConversationTabs';
import { tabAt } from '../conversations';

const IS_MAC = detectMac();

export interface TabShortcutTargets {
  openIds: Id[];
  conversationId: Id | null;
  currentTab: ChatConversationSummary | undefined;
  canCreate: boolean;
  create: () => void;
  close: (c: ChatConversationSummary) => void;
  select: (id: Id | null) => void;
}

function handleTabKey(e: KeyboardEvent, k: TabShortcutTargets) {
  if (e.defaultPrevented || e.isComposing || isModalOpen()) return;
  if (matchesShortcut(e, NEW_TAB_KEYS, IS_MAC)) {
    e.preventDefault();
    if (k.canCreate) k.create();
    return;
  }
  if (matchesShortcut(e, CLOSE_TAB_KEYS, IS_MAC)) {
    e.preventDefault();
    if (k.currentTab) k.close(k.currentTab);
    return;
  }
  for (let n = 1; n <= 9; n++) {
    if (!matchesShortcut(e, `mod+alt+${n}`, IS_MAC)) continue;
    e.preventDefault();
    const target = n === 9 && k.openIds.length > 0 ? k.openIds[k.openIds.length - 1]! : tabAt(k.openIds, n);
    if (target !== undefined && target !== k.conversationId) k.select(target);
    return;
  }
}

export function useTabShortcuts(enabled: boolean, targets: TabShortcutTargets) {
  const keys = useRef(targets);
  keys.current = targets;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => handleTabKey(e, keys.current);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
