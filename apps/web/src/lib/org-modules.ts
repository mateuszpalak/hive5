import { useSyncExternalStore } from 'react';
import type { ModuleState, ModulesOff } from '@hive/contracts';

/**
 * PLQ-639 (D86): which optional modules are switched off in each org, on the client.
 *
 * Fed by the WS `hello` (`modulesOff`, every org of the connection, on every connect) and the event
 * `modules.changed` (live, after an admin flips a switch), both in `lib/ws.ts`, and by
 * `GET /api/modules` (Settings → Modules). Nothing known = every module on: a server without the
 * capability `org-modules` never sends any of it, so nothing is hidden there. The last known state
 * of each org is remembered in `localStorage`, so a reload does not flash (and fetch) a switched-off
 * module before the hello lands; the hello always wins.
 *
 *   const on = useModuleEnabled('workflows');
 *   const off = useModulesOff(); // ReadonlySet of the module ids that are off in the current org
 */

const NONE: ReadonlySet<string> = new Set();
let offByOrg = new Map<string, ReadonlySet<string>>();
/** the session's org (`setApiOrg`) */
let currentOrg: string | null = null;
const listeners = new Set<() => void>();

function sameSet(a: ReadonlySet<string> | undefined, b: ReadonlySet<string>): boolean {
  return (a ?? NONE).size === b.size && [...b].every((id) => a?.has(id));
}

const storageKey = (orgId: string) => `hive.modulesOff.${orgId}`;

/** the remembered state of an org from an earlier visit (null: none, or storage unavailable) */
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
  } catch {
    // private window or blocked storage: the hello still brings the state
  }
}

function emit(): void {
  listeners.forEach((l) => l());
}

export const orgModules = {
  /** the module ids that are off in `orgId` (an empty set while unknown) */
  offIn(orgId: string | null | undefined): ReadonlySet<string> {
    if (!orgId) return NONE;
    let known = offByOrg.get(orgId);
    if (!known) {
      // cached in the map without an emit: the same answer on every read until the server says
      known = remembered(orgId) ?? NONE;
      offByOrg = new Map(offByOrg).set(orgId, known);
    }
    return known;
  },
  /** replace the state of one org; listeners run only when it changed */
  setOff(orgId: string, ids: readonly string[]): void {
    const next = new Set(ids);
    remember(orgId, next);
    if (sameSet(orgModules.offIn(orgId), next)) return;
    offByOrg = new Map(offByOrg).set(orgId, next);
    emit();
  },
  /** the WS `hello` (every org of the connection); absent on a server without `org-modules`: nothing changes */
  announce(modulesOff: ModulesOff | undefined): void {
    for (const { orgId, ids } of modulesOff ?? []) orgModules.setOff(orgId, ids);
  },
  /** the session's org, set with `setApiOrg` while the session provider renders */
  setCurrentOrg(orgId: string | null): void {
    // no emit: it runs while the session provider renders, and a new org re-renders the whole app anyway
    currentOrg = orgId;
  },
  /** from a module list (`GET /api/modules`, `modules.changed`) */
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
  /** tests */
  reset(): void {
    for (const orgId of offByOrg.keys()) remember(orgId, NONE);
    offByOrg = new Map();
    currentOrg = null;
    emit();
  },
};

/**
 * Is the module on in the current org (outside React: slot lists, menu entries)? Unknown ids and an
 * unknown state count as on. Components re-read it when the shell re-renders on a change.
 */
export function isModuleOn(id: string): boolean {
  return !orgModules.offIn(currentOrg).has(id);
}

const currentOff = () => orgModules.offIn(currentOrg);

/**
 * The module ids that are off in the current org (empty while unknown or on an older server). The
 * current org is the session's (`setApiOrg`), so this also works outside the session provider
 * (nothing is off there).
 */
export function useModulesOff(): ReadonlySet<string> {
  return useSyncExternalStore(orgModules.subscribe, currentOff, currentOff);
}

/** Is the module `id` on in the current org? Core and unknown modules are always on. */
export function useModuleEnabled(id: string): boolean {
  return !useModulesOff().has(id);
}

/** Keep only the items whose module is on (`moduleOf` gives an item's module, undefined = core). */
export function enabledOnly<T>(items: readonly T[], off: ReadonlySet<string>, moduleOf: (item: T) => string | undefined): T[] {
  if (!off.size) return [...items];
  return items.filter((item) => {
    const id = moduleOf(item);
    return !id || !off.has(id);
  });
}
