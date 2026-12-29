import type { AgentDetails, CatalogItemDetail, CatalogItemView, CatalogKind, ChatChannelView, DashboardData, Device, Id } from '@hive/contracts';
import type {
  ChannelDocumentToggle,
  DeviceSetup,
  DmMember,
  HandoffButtonProps,
  HandoffDialogProps,
  InstallDialogProps,
  NewAgentRequest,
  ProvidedQuery,
  PublishButtonProps,
  PublishDialogProps,
  RunWhereFieldProps,
  RunnerFieldProps,
  RunnerSelectProps,
} from '@/module-api';
import { isModuleOn, useModulesOff } from '@/lib/org-modules';
import { provided, providerOf } from '@/lib/provides';
import type { ModuleProvides, ModuleProvidesKey } from '@/module-api';
import type { ChipDirectory } from '@/lib/search-chips';
import { modulesMessages } from './modules.messages';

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

const noDeviceSetup: DeviceSetup = { loading: false, hasDevice: null, needed: false, serverJustInstalled: false, actions: null, hostSteps: null, hide: () => {} };
function useNoDeviceSetup(): DeviceSetup {
  return noDeviceSetup;
}

export function useDeviceSetup(): DeviceSetup {
  const useImpl = provided('useDeviceSetup') ?? useNoDeviceSetup;
  const value = useImpl();
  return useProviderOff('useDeviceSetup') ? noDeviceSetup : value;
}

const noAgents = { data: undefined, isLoading: false } as const;
function useNoAgents(): { data: { id: Id; name: string; slug: string; avatar: string | null }[] | undefined; isLoading: boolean } {
  return noAgents;
}

export function useAgentList(): { data: { id: Id; name: string; slug: string; avatar: string | null; builtIn?: boolean }[] | undefined; isLoading: boolean } {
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

export function PublishButton(props: PublishButtonProps) {
  const C = useProvided('PublishButton');
  return C ? <C {...props} /> : null;
}

export function PublishDialog(props: PublishDialogProps) {
  const C = useProvided('PublishDialog');
  return C ? <C {...props} /> : null;
}

function useNoChannelDocument(_channelId: Id): ChannelDocumentToggle | null {
  return null;
}

export function useChannelDocument(channelId: Id): ChannelDocumentToggle | null {
  const useImpl = provided('useChannelDocument') ?? useNoChannelDocument;
  const value = useImpl(channelId);
  return useProviderOff('useChannelDocument') ? null : value;
}

const noQuery = { data: undefined, isLoading: false, isError: false, error: null } as const;

function useNoAgentProfile(_agentId: Id | null | undefined): ProvidedQuery<{ agent: AgentDetails }> {
  return noQuery;
}

export function useAgentProfile(agentId: Id | null | undefined): ProvidedQuery<{ agent: AgentDetails }> {
  const useImpl = provided('useAgentProfile') ?? useNoAgentProfile;
  const value = useImpl(agentId);
  return useProviderOff('useAgentProfile') ? noQuery : value;
}

function useNoOrgAgents(): ProvidedQuery<AgentDetails[]> {
  return noQuery;
}

export function useOrgAgents(): ProvidedQuery<AgentDetails[]> {
  const useImpl = provided('useOrgAgents') ?? useNoOrgAgents;
  const value = useImpl();
  return useProviderOff('useOrgAgents') ? noQuery : value;
}

const noNames: Record<string, string> = {};
function useNoProviderNames(): Record<string, string> {
  return noNames;
}

export function useProviderNames(): Record<string, string> {
  const useImpl = provided('useProviderNames') ?? useNoProviderNames;
  const value = useImpl();
  return useProviderOff('useProviderNames') ? noNames : value;
}

export function startDm(members: DmMember[]): Promise<{ id: Id }> {
  const open = providedAction('startDm');
  return open ? open(members) : Promise.reject(new Error(modulesMessages.t('turnedOff', { name: modulesMessages.t('module.chat.name') })));
}

export function dashboardFetcher(): ((projectId: Id | null) => Promise<DashboardData>) | undefined {
  return providedAction('fetchDashboard');
}

export function useDashboardFetcher(): ((projectId: Id | null) => Promise<DashboardData>) | undefined {
  return useProvided('fetchDashboard');
}

function useNoCatalogItems(_kind?: CatalogKind, _q?: string): ProvidedQuery<CatalogItemView[]> {
  return noQuery;
}

export function useCatalogItems(kind?: CatalogKind, q?: string): ProvidedQuery<CatalogItemView[]> {
  const useImpl = provided('useCatalogItems') ?? useNoCatalogItems;
  const value = useImpl(kind, q);
  return useProviderOff('useCatalogItems') ? noQuery : value;
}

function useNoCatalogItem(_kind: string, _slug: string, _version?: string): ProvidedQuery<CatalogItemDetail> {
  return noQuery;
}

export function useCatalogItem(kind: string, slug: string, version?: string): ProvidedQuery<CatalogItemDetail> {
  const useImpl = provided('useCatalogItem') ?? useNoCatalogItem;
  const value = useImpl(kind, slug, version);
  return useProviderOff('useCatalogItem') ? noQuery : value;
}
