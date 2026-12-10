import { useSyncExternalStore } from 'react';
import type { ModuleState, ModulesOff } from '@hive/contracts';

const NONE: ReadonlySet<string> = new Set();
let offByOrg = new Map<string, ReadonlySet<string>>();
let currentOrg: string | null = null;
const listeners = new Set<() => void>();

function sameSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string>): boolean {
  return (a ?? NONE).size === b.size && [...b].every((id) => a?.has(id));
}

const storageKey = (orgId: string) => `hive.modulesOff.${orgId}`;

function remembered(orgId: string): ReadonlySet<string> | null {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(orgId));
    const ids: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(ids) ? new Set(ids.filter((id): id is string => typeof id === 'string')) : null;
  } catch {
    return null;
  }
}

function remember(orgId: string, ids: ReadonlySet<string>): void {
  try {
    if (ids.size) globalThis.localStorage?.setItem(storageKey(orgId), JSON.stringify([...ids]));
    else globalThis.localStorage?.removeItem(storageKey(orgId));
  } catch {}
}

function emit(): void {
  listeners.forEach((l) => l());
}

export const orgModules = {
  offIn(orgId: string | null | undefined): ReadonlySet<string> {
    if (!orgId) return NONE;
    let known = offByOrg.get(orgId);
    if (!known) {
      known = remembered(orgId) ?? NONE;
      offByOrg = new Map(offByOrg).set(orgId, known);
    }
    return known;
  },
  setOff(orgId: string, ids: readonly string[]): void {
    const next = new Set(ids);
    remember(orgId, next);
    if (sameSet(orgModules.offIn(orgId), next)) return;
    offByOrg = new Map(offByOrg).set(orgId, next);
    emit();
  },
  announce(modulesOff: ModulesOff | undefined): void {
    for (const { orgId, ids } of modulesOff ?? []) orgModules.setOff(orgId, ids);
  },
  setCurrentOrg(orgId: string | null): void {
    currentOrg = orgId;
  },
  setStates(orgId: string, modules: readonly ModuleState[]): void {
    orgModules.setOff(
      orgId,
      modules.filter((m) => !m.enabled).map((m) => m.id),
    );
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  reset(): void {
    for (const orgId of offByOrg.keys()) remember(orgId, NONE);
    offByOrg = new Map();
    currentOrg = null;
    emit();
  },
};

export function isModuleOn(id: string): boolean {
  return !orgModules.offIn(currentOrg).has(id);
}

const currentOff = () => orgModules.offIn(currentOrg);

export function useModulesOff(): ReadonlySet<string> {
  return useSyncExternalStore(orgModules.subscribe, currentOff, currentOff);
}

export function useModuleEnabled(id: string): boolean {
  return !useModulesOff().has(id);
}

export function enabledOnly<T>(items: readonly T[], off: ReadonlySet<string>, moduleOf: (item: T) => string | undefined): T[] {
  if (!off.size) return [...items];
  return items.filter((item) => {
    const id = moduleOf(item);
    return !id || !off.has(id);
  });
}
