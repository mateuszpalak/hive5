import { useCallback, useSyncExternalStore } from 'react';
import { useSession } from '../session';

const KEY = 'hive.panel.groups';
type Choices = Readonly<Record<string, boolean>>;

const NO_CHOICES: Choices = {};
const cache = new Map<string, Choices>();
const listeners = new Set<() => void>();

function parse(raw: string | null): Choices {
  const value: unknown = JSON.parse(raw ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return NO_CHOICES;
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
}

function read(userId: string): Choices {
  const hit = cache.get(userId);
  if (hit) return hit;
  let value = NO_CHOICES;
  try {
    value = parse(localStorage.getItem(`${KEY}.${userId}`));
  } catch {}
  cache.set(userId, value);
  return value;
}

function write(userId: string, choices: Choices): void {
  cache.set(userId, choices);
  try {
    localStorage.setItem(`${KEY}.${userId}`, JSON.stringify(choices));
  } catch {}
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePanelGroups(openByDefault: readonly string[]): { isOpen: (id: string) => boolean; toggle: (id: string) => void } {
  const { user } = useSession();
  const choices = useSyncExternalStore(
    subscribe,
    () => read(user.id),
    () => NO_CHOICES,
  );
  const isOpen = useCallback((id: string) => choices[id] ?? openByDefault.includes(id), [choices, openByDefault]);
  const toggle = useCallback((id: string) => write(user.id, { ...read(user.id), [id]: !(read(user.id)[id] ?? openByDefault.includes(id)) }), [user.id, openByDefault]);
  return { isOpen, toggle };
}

export function resetPanelGroupsCache(): void {
  cache.clear();
}
