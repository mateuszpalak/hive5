/**
 * PLQ-421: what the client knows about the server's contract — its `contractRevision` and
 * `capabilities`, from the WS `hello` (every connect) and from `/api/health`. One small store, read
 * with `useServerContract()` / `useServerCapability()`.
 *
 * Gate UI on capabilities, never on version numbers: `useServerCapability('dm-tabs')` is `true` or
 * `false`, or `null` while unknown (not loaded yet, or a server older than revision 1 that does not
 * say) — then keep today's behaviour instead of hiding things that may well work.
 */
import { useSyncExternalStore } from 'react';
import { lazyRecord } from '@/lib/i18n';
import { libMessages } from './messages';
import {
  API_CONTRACT_REVISION,
  contractCompatibility,
  missingCapabilities,
  readServerContract,
  SERVER_CAPABILITIES,
  serverHas,
  type AnnouncedContract,
  type ContractCompatibility,
  type ServerCapability,
  type ServerContract,
} from '@hive/contracts';

/** what the person loses without a capability (shown in the update banner and next to gated UI) */
export const CAPABILITY_LABEL: Readonly<Record<ServerCapability, string>> = lazyRecord(SERVER_CAPABILITIES, (c) => libMessages.t(`capability.${c}`));

let current: ServerContract | null = null;
let version: string | null = null;
const listeners = new Set<() => void>();

function sameContract(a: ServerContract | null, b: ServerContract): boolean {
  if (!a || a.revision !== b.revision) return false;
  if (a.capabilities === null || b.capabilities === null) return a.capabilities === b.capabilities;
  return a.capabilities.size === b.capabilities.size && [...a.capabilities].every((c) => b.capabilities!.has(c));
}

export const serverContract = {
  get(): ServerContract | null {
    return current;
  },
  /** from a WS hello or a health response; listeners run only when something changed */
  announce(announced: AnnouncedContract): void {
    const next = readServerContract(announced);
    if (sameContract(current, next)) return;
    current = next;
    listeners.forEach((l) => l());
  },
  /** the server's version from /api/health (shown in a `ContractError`) */
  noteVersion(v: string | null): void {
    version = v;
  },
  version(): string | null {
    return version;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  /** tests */
  reset(): void {
    current = null;
    version = null;
    mismatch = null;
    listeners.forEach((l) => l());
    mismatchListeners.forEach((l) => l());
  },
};

/** PLQ-422: the last response that did not match its contract schema (cleared by a full reload) */
export interface ContractMismatch {
  /** `GET /api/me` */
  endpoint: string;
  message: string;
}

let mismatch: ContractMismatch | null = null;
const mismatchListeners = new Set<() => void>();

export function reportContractMismatch(next: ContractMismatch): void {
  if (mismatch?.endpoint === next.endpoint && mismatch.message === next.message) return;
  mismatch = next;
  mismatchListeners.forEach((l) => l());
}

function subscribeMismatch(listener: () => void): () => void {
  mismatchListeners.add(listener);
  return () => mismatchListeners.delete(listener);
}

const getMismatch = () => mismatch;

export function useContractMismatch(): ContractMismatch | null {
  return useSyncExternalStore(subscribeMismatch, getMismatch, getMismatch);
}

/** true / false, or null while unknown — outside React (e.g. error messages) */
export function serverSupports(capability: ServerCapability): boolean | null {
  return serverHas(current, capability);
}

export function useServerContract(): ServerContract | null {
  return useSyncExternalStore(serverContract.subscribe, serverContract.get, serverContract.get);
}

export function useServerCapability(capability: ServerCapability): boolean | null {
  return serverHas(useServerContract(), capability);
}

export interface ContractState {
  contract: ServerContract;
  compatibility: ContractCompatibility;
  /** known capabilities the server lacks */
  missing: ServerCapability[];
}

export function contractState(contract: ServerContract | null, clientRevision = API_CONTRACT_REVISION): ContractState | null {
  if (!contract) return null;
  return { contract, compatibility: contractCompatibility(contract.revision, clientRevision), missing: missingCapabilities(contract) };
}

export function useContractState(): ContractState | null {
  return contractState(useServerContract());
}

/** one-line title of an incompatible state (banner, status bar tooltip) */
export function compatibilityTitle(c: ContractCompatibility): string | null {
  if (c.status === 'server-outdated') return libMessages.t('contract.serverOutdated', { server: c.server, required: c.required });
  if (c.status === 'client-outdated') return libMessages.t('contract.clientOutdated', { server: c.server, client: c.client });
  return null;
}

/** what does not work, in words — empty when the server does not say */
export function missingLabels(missing: readonly ServerCapability[]): string[] {
  return missing.map((c) => CAPABILITY_LABEL[c]);
}
