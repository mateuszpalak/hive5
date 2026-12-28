import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';

export type RunView = 'work' | 'changes';
export interface RunPlace {
  view: RunView;
  rawLog?: boolean;
}

const PLACES: Readonly<Record<string, RunPlace>> = {
  work: { view: 'work' },
  activity: { view: 'work' },
  raw: { view: 'work', rawLog: true },
  changes: { view: 'changes' },
  review: { view: 'changes' },
  '#przeglad': { view: 'changes' },
  '#zmiany': { view: 'changes' },
  '#uwagi': { view: 'work' },
  '#continue': { view: 'work' },
};

export function placeOfAddress(search: string, hash: string): RunPlace | null {
  const byHash = hash ? PLACES[`#${hash.replace(/^#/, '')}`] : undefined;
  return byHash ?? PLACES[new URLSearchParams(search).get('view')?.replace(/^"|"$/g, '') ?? ''] ?? null;
}

export function useRunView(runId: string) {
  const navigate = useNavigate();
  const search = useLocation({ select: (l) => l.searchStr });
  const hash = useLocation({ select: (l) => l.hash });
  const named = placeOfAddress(search, hash);
  const [view, setView] = useState<RunView>(named?.view ?? 'work');
  const [openRawLog] = useState(named?.rawLog === true);
  const namedView = named?.view;
  useEffect(() => {
    if (namedView) setView(namedView);
  }, [namedView, hash]);
  const changeView = (next: RunView) => {
    if (next === view) return;
    setView(next);
    void navigate({ to: '/agents/runs/$runId', params: { runId }, search: ((old: Record<string, unknown>) => ({ ...old, view: next })) as never, hash: '', replace: true });
  };
  return { view, changeView, openRawLog };
}
