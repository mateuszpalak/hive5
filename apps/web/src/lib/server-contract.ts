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
  announce(announced: AnnouncedContract): void {
    const next = readServerContract(announced);
    if (sameContract(current, next)) return;
    current = next;
    listeners.forEach((l) => l());
  },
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
  reset(): void {
    current = null;
    version = null;
    mismatch = null;
    listeners.forEach((l) => l());
    mismatchListeners.forEach((l) => l());
  },
};

export interface ContractMismatch {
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
  missing: ServerCapability[];
}

export function contractState(contract: ServerContract | null, clientRevision = API_CONTRACT_REVISION): ContractState | null {
  if (!contract) return null;
  return { contract, compatibility: contractCompatibility(contract.revision, clientRevision), missing: missingCapabilities(contract) };
}

export function useContractState(): ContractState | null {
  return contractState(useServerContract());
}

export function compatibilityTitle(c: ContractCompatibility): string | null {
  if (c.status === 'server-outdated') return libMessages.t('contract.serverOutdated', { server: c.server, required: c.required });
  if (c.status === 'client-outdated') return libMessages.t('contract.clientOutdated', { server: c.server, client: c.client });
  return null;
}

export function missingLabels(missing: readonly ServerCapability[]): string[] {
  return missing.map((c) => CAPABILITY_LABEL[c]);
}
