import { useEffect, useState } from 'react';
import { useLocation } from '@tanstack/react-router';

export type RunView = 'activity' | 'raw' | 'review' | 'changes';
const REVIEW_HASH = '#przeglad';
const CHANGES_HASH = '#zmiany';
const VIEW_KEY = 'hive.agents.runView';

function viewOfHash(hash: string): RunView | null {
  const h = hash.startsWith('#') ? hash : `#${hash}`;
  return h === REVIEW_HASH ? 'review' : h === CHANGES_HASH ? 'changes' : null;
}

function initialView(): RunView {
  const fromHash = typeof window !== 'undefined' ? viewOfHash(window.location.hash) : null;
  if (fromHash) return fromHash;
  try {
    return localStorage.getItem(VIEW_KEY) === 'raw' ? 'raw' : 'activity';
  } catch {
    return 'activity';
  }
}

export function useRunView(runId: string) {
  const [view, setView] = useState<RunView>(initialView);
  const hash = useLocation({ select: (l) => l.hash });
  useEffect(() => {
    const v = viewOfHash(hash);
    if (v) setView(v);
  }, [hash, runId]);
  const changeView = (v: RunView) => {
    setView(v);
    try {
      if (v === 'activity' || v === 'raw') localStorage.setItem(VIEW_KEY, v);
    } catch {}
  };
  return [view, changeView] as const;
}
