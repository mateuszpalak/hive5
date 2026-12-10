import type { ChatChannelView, Device, Id } from '@hive/contracts';
import type { HandoffButtonProps, HandoffDialogProps, InstallDialogProps, NewAgentRequest, RunWhereFieldProps, RunnerFieldProps, RunnerSelectProps } from '@/module-api';
import { isModuleOn, useModulesOff } from '@/lib/org-modules';
import { provided, providerOf } from '@/lib/provides';
import type { ModuleProvides, ModuleProvidesKey } from '@/module-api';
import type { ChipDirectory } from '@/lib/search-chips';

/**
 * PLQ-635 (PLQ-624): the '@/shell' facades of what modules provide (`WebModule.provides`). A module
 * imports these instead of another module's files; the shell itself never calls a module's HTTP
 * API. When the providing module is not installed the facade renders nothing or returns empty data,
 * so the module's UI disappears cleanly wherever it was used.
 *
 * Hooks: the registry is filled once at startup, so `useImpl` is the same function on every render
 * (the rules of hooks hold).
 *
 * PLQ-639 (D86): while the providing module is switched off in the org, a facade falls back the
 * same way. Components and actions are simply left out; a hook keeps calling the module's hook (the
 * hook order must not change) and returns the fallback's value instead.
 */

/** the component a module provides, or undefined when no module does or it is switched off */
function useProvided<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  const off = useModulesOff();
  const owner = providerOf(key);
  return owner && off.has(owner) ? undefined : provided(key);
}

/** an action a module provides, or undefined when no module does or it is switched off (outside React) */
function providedAction<K extends ModuleProvidesKey>(key: K): ModuleProvides[K] | undefined {
  return isModuleOn(providerOf(key) ?? '') ? provided(key) : undefined;
}

/** true while the module that provides `key` is switched off in the org */
function useProviderOff(key: ModuleProvidesKey): boolean {
  const owner = providerOf(key);
  return useModulesOff().has(owner ?? '');
}

// --- runners ----------------------------------------------------------------------------------

const noDevices = { data: undefined } as const;
function useNoDevices(): { data: Device[] | undefined } {
  return noDevices;
}

/** The org's devices (`GET /api/runners/devices`); `data` stays undefined without the runners module. */
export function useRunnerDeviceList(): { data: Device[] | undefined } {
  const useImpl = provided('useRunnerDevices') ?? useNoDevices;
  const value = useImpl();
  return useProviderOff('useRunnerDevices') ? noDevices : value;
}

/** Where one run executes (D60, D65): the runners module's device choice. */
export function RunnerSelect(props: RunnerSelectProps) {
  const C = useProvided('RunnerSelect');
  return C ? <C {...props} /> : null;
}

/** D65: `RunnerSelect` with its label, the help line and the server sandbox warning. */
export function RunnerField(props: RunnerFieldProps) {
  const C = useProvided('RunnerField');
  return C ? <C {...props} /> : null;
}

/** PLQ-574: "Where to run" of a workflow or an automation. */
export function RunWhereField(props: RunWhereFieldProps) {
  const C = useProvided('RunWhereField');
  return C ? <C {...props} /> : null;
}

/** D60 (a1): "You have no device" with the ways to add one; nothing when I have a device. */
export function NoDeviceHint(props: { className?: string }) {
  const C = useProvided('NoDeviceHint');
  return C ? <C {...props} /> : null;
}

/** D60 (a1, h3): the Dashboard's "Add a device" card. */
export function AddDeviceCard(props: { className?: string }) {
  const C = useProvided('AddDeviceCard');
  return C ? <C {...props} /> : null;
}

// --- agents -----------------------------------------------------------------------------------

function useNoServerAgents(): boolean {
  return false;
}

/** D60 (h2): the transitional server mode is on. Off without the agents module (nothing offers the server). */
export function useServerAgents(): boolean {
  const useImpl = provided('useServerAgents') ?? useNoServerAgents;
  const value = useImpl();
  return useProviderOff('useServerAgents') ? false : value;
}

/** PLQ-556 (D53): the "No sandbox" warning where the chosen runner is the server. */
export function ServerSandboxWarning(props: { target: string | null | undefined; className?: string }) {
  const C = useProvided('ServerSandboxWarning');
  return C ? <C {...props} /> : null;
}

const noAgents = { data: undefined, isLoading: false } as const;
function useNoAgents(): { data: { id: Id; name: string }[] | undefined; isLoading: boolean } {
  return noAgents;
}

/** The agents of the org; `data` stays undefined without the agents module. */
export function useAgentList(): { data: { id: Id; name: string }[] | undefined; isLoading: boolean } {
  const useImpl = provided('useAgentList') ?? useNoAgents;
  const value = useImpl();
  return useProviderOff('useAgentList') ? noAgents : value;
}

const notConnected = { connected: undefined, isLoading: false } as const;
function useNoProvider(_provider: string): { connected: boolean | undefined; isLoading: boolean } {
  return notConnected;
}

/** My account of an AI provider is connected (undefined while loading, or without the agents module). */
export function useProviderConnected(provider: string): { connected: boolean | undefined; isLoading: boolean } {
  const useImpl = provided('useProviderConnected') ?? useNoProvider;
  const value = useImpl(provider);
  return useProviderOff('useProviderConnected') ? notConnected : value;
}

/** Open "New agent" (the agents module); nothing happens without it. */
export function openNewAgent(req?: NewAgentRequest): void {
  providedAction('openNewAgent')?.(req);
}

/** A team template of "New agent" (id and name), null without the agents module. */
export function agentTeamTemplate(id: string): { id: string; name: string } | null {
  return providedAction('agentTeamTemplate')?.(id) ?? null;
}

// --- team -------------------------------------------------------------------------------------

/** "Hand off…" (PLAN §5a): the team module's button and dialog. */
export function HandoffButton(props: HandoffButtonProps) {
  const C = useProvided('HandoffButton');
  return C ? <C {...props} /> : null;
}

/** "Hand off…": pick a teammate with free limits and send them a request. */
export function HandoffDialog(props: HandoffDialogProps) {
  const C = useProvided('HandoffDialog');
  return C ? <C {...props} /> : null;
}

// --- chat -------------------------------------------------------------------------------------

const noChannels = { data: undefined, isLoading: false } as const;
function useNoChannels(): { data: ChatChannelView[] | undefined; isLoading: boolean } {
  return noChannels;
}

/** My conversations with their unread counters (the chat module's cache); undefined without chat. */
export function useChatChannels(): { data: ChatChannelView[] | undefined; isLoading: boolean } {
  const useImpl = provided('useChatChannels') ?? useNoChannels;
  const value = useImpl();
  return useProviderOff('useChatChannels') ? noChannels : value;
}

const noDirectory = { data: undefined } as const;
function useNoDirectory(_enabled?: boolean): { data: ChipDirectory | undefined } {
  return noDirectory;
}

/** People and agents of the chat directory (search chips, mentions); undefined without chat. */
export function useChatDirectory(enabled = true): { data: ChipDirectory | undefined } {
  const useImpl = provided('useChatDirectory') ?? useNoDirectory;
  const value = useImpl(enabled);
  return useProviderOff('useChatDirectory') ? noDirectory : value;
}

// --- marketplace ------------------------------------------------------------------------------

/** The marketplace's install / update dialog with its dependency plan; nothing without the marketplace. */
export function InstallDialog(props: InstallDialogProps) {
  const C = useProvided('InstallDialog');
  return C ? <C {...props} /> : null;
}
