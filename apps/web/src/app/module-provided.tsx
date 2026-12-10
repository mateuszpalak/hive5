import type { ChatChannelView, Device, Id } from '@hive/contracts';
import type { HandoffButtonProps, HandoffDialogProps, InstallDialogProps, NewAgentRequest, RunWhereFieldProps, RunnerFieldProps, RunnerSelectProps } from '@/module-api';
import { isModuleOn, useModulesOff } from '@/lib/org-modules';
import { provided, providerOf } from '@/lib/provides';
import type { ModuleProvides, ModuleProvidesKey } from '@/module-api';
import type { ChipDirectory } from '@/lib/search-chips';

function useProvided<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  const off = useModulesOff();
  const owner = providerOf(key);
  return owner && off.has(owner) ? undefined : provided(key);
}

function providedAction<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  return isModuleOn(providerOf(key) ?? '') ? provided(key) : undefined;
}

function useProviderOff(key: ModuleProvidesKey): boolean {
  const owner = providerOf(key);
  return useModulesOff().has(owner ?? '');
}

const noDevices = { data: undefined } as const;
function useNoDevices(): { data: Device[] | undefined } {
  return noDevices;
}

export function useRunnerDeviceList(): { data: Device[] | undefined } {
  const useImpl = provided('useRunnerDevices') ?? useNoDevices;
  const value = useImpl();
  return useProviderOff('useRunnerDevices') ? noDevices : value;
}

export function RunnerSelect(props: RunnerSelectProps) {
  const C = useProvided('RunnerSelect');
  return C ? <C {...props} /> : null;
}

export function RunnerField(props: RunnerFieldProps) {
  const C = useProvided('RunnerField');
  return C ? <C {...props} /> : null;
}

export function RunWhereField(props: RunWhereFieldProps) {
  const C = useProvided('RunWhereField');
  return C ? <C {...props} /> : null;
}

export function NoDeviceHint(props: { className?: string }) {
  const C = useProvided('NoDeviceHint');
  return C ? <C {...props} /> : null;
}

export function AddDeviceCard(props: { className?: string }) {
  const C = useProvided('AddDeviceCard');
  return C ? <C {...props} /> : null;
}

function useNoServerAgents(): boolean {
  return false;
}

export function useServerAgents(): boolean {
  const useImpl = provided('useServerAgents') ?? useNoServerAgents;
  const value = useImpl();
  return useProviderOff('useServerAgents') ? false : value;
}

export function ServerSandboxWarning(props: { target: string | null | undefined; className?: string }) {
  const C = useProvided('ServerSandboxWarning');
  return C ? <C {...props} /> : null;
}

const noAgents = { data: undefined, isLoading: false } as const;
function useNoAgents(): { data: { id: Id; name: string }[] | undefined; isLoading: boolean } {
  return noAgents;
}

export function useAgentList(): { data: { id: Id; name: string }[] | undefined; isLoading: boolean } {
  const useImpl = provided('useAgentList') ?? useNoAgents;
  const value = useImpl();
  return useProviderOff('useAgentList') ? noAgents : value;
}

const notConnected = { connected: undefined, isLoading: false } as const;
function useNoProvider(_provider: string): { connected: boolean | undefined; isLoading: boolean } {
  return notConnected;
}

export function useProviderConnected(provider: string): { connected: boolean | undefined; isLoading: boolean } {
  const useImpl = provided('useProviderConnected') ?? useNoProvider;
  const value = useImpl(provider);
  return useProviderOff('useProviderConnected') ? notConnected : value;
}

export function openNewAgent(req?: NewAgentRequest): void {
  providedAction('openNewAgent')?.(req);
}

export function agentTeamTemplate(id: string): { id: string; name: string } | null {
  return providedAction('agentTeamTemplate')?.(id) ?? null;
}

export function HandoffButton(props: HandoffButtonProps) {
  const C = useProvided('HandoffButton');
  return C ? <C {...props} /> : null;
}

export function HandoffDialog(props: HandoffDialogProps) {
  const C = useProvided('HandoffDialog');
  return C ? <C {...props} /> : null;
}

const noChannels = { data: undefined, isLoading: false } as const;
function useNoChannels(): { data: ChatChannelView[] | undefined; isLoading: boolean } {
  return noChannels;
}

export function useChatChannels(): { data: ChatChannelView[] | undefined; isLoading: boolean } {
  const useImpl = provided('useChatChannels') ?? useNoChannels;
  const value = useImpl();
  return useProviderOff('useChatChannels') ? noChannels : value;
}

const noDirectory = { data: undefined } as const;
function useNoDirectory(_enabled?: boolean): { data: ChipDirectory | undefined } {
  return noDirectory;
}

export function useChatDirectory(enabled = true): { data: ChipDirectory | undefined } {
  const useImpl = provided('useChatDirectory') ?? useNoDirectory;
  const value = useImpl(enabled);
  return useProviderOff('useChatDirectory') ? noDirectory : value;
}

export function InstallDialog(props: InstallDialogProps) {
  const C = useProvided('InstallDialog');
  return C ? <C {...props} /> : null;
}
