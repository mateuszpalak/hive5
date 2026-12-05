import { Globe, GlobeLock, Unplug } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import {
  AGENT_NETWORK_MODES,
  DEFAULT_AGENT_NETWORK,
  effectiveAgentEgress,
  providerEgressDomains,
  type AgentNetworkMode,
  type AgentEffectiveEgress,
  type AgentNetworkSetting,
  type AgentRunNetwork,
  type AgentsRuntimeResponse,
  type EgressSettingsResponse,
} from '@hive/contracts';
import { api, useServerCapability } from '@/shell';
import { Badge, cn, Field, Select } from '@/ui';
import { EntryAdder, EntryChips, useEgressSettings } from './egress';
import { networkMessages } from './network.messages';
import type { AgentDetails } from './types';

/**
 * PLQ-562: "Network access" of an agent. The form field (create and edit), the agent page's chip and
 * the run page's chip. The rule that combines the agent's setting with the org / project allowlist
 * is `effectiveAgentEgress` in `@hive/contracts`, the same function the server uses for runs.
 */

const ICON: Record<AgentNetworkMode, typeof Globe> = { none: Unplug, allowlist: GlobeLock, allowlist_plus: GlobeLock, full: Globe };

/** whether the org permits this mode (null = not known yet: nothing is disabled) */
function permitted(mode: AgentNetworkMode, data: EgressSettingsResponse | undefined): boolean {
  if (!data) return true;
  if (mode === 'full') return Boolean(data.org.agentFullAccess);
  if (mode === 'allowlist_plus') return Boolean(data.org.agentExtraDomains);
  return true;
}

/**
 * The form field. Narrowing is always offered; "Allowlist + own domains" and "Full access" are
 * disabled with the reason when the org does not permit them. An agent that already has a setting the
 * org withdrew keeps it selectable (the server accepts an unchanged setting) and says what its runs get.
 */
export function NetworkAccessField({
  value,
  onChange,
  provider,
  saved,
  compact,
}: {
  value: AgentNetworkSetting;
  onChange: (v: AgentNetworkSetting) => void;
  provider: string;
  /** the agent's stored setting (edit form) */
  saved?: AgentNetworkSetting | undefined;
  /** a select instead of the cards (the "New agent" dialog) */
  compact?: boolean;
}) {
  const { t } = networkMessages.useT();
  const supported = useServerCapability('agent-network') !== false;
  const { query } = useEgressSettings();
  if (!supported) return <p className="text-xs text-muted">{t('unsupported')}</p>;
  const data = query.data;
  const allowed = (mode: AgentNetworkMode) => permitted(mode, data) || saved?.mode === mode;
  const kept = data && !permitted(value.mode, data) && saved?.mode === value.mode;
  const pick = (mode: AgentNetworkMode) => onChange({ mode, extraDomains: mode === 'allowlist_plus' ? value.extraDomains : [] });
  const extras =
    value.mode === 'allowlist_plus' ? (
      <div className="space-y-2">
        <EntryAdder
          label={t('extraLabel')}
          help={t('extraHelp')}
          entries={value.extraDomains}
          disabled={!allowed('allowlist_plus')}
          nested
          onAdd={(e) => onChange({ ...value, extraDomains: [...value.extraDomains, e] })}
        />
        <EntryChips entries={value.extraDomains} empty={t('extraEmpty')} onRemove={(e) => onChange({ ...value, extraDomains: value.extraDomains.filter((x) => x !== e) })} />
      </div>
    ) : null;
  const notes = (
    <>
      {kept && <p className="text-xs text-muted">{t('notPermittedKept')}</p>}
      {value.mode === 'none' && providerEgressDomains(provider).length === 0 && <p className="text-xs text-muted">{t('unknownProvider')}</p>}
    </>
  );

  if (compact)
    return (
      <div className="space-y-2">
        <Field label={t('legend')} help={permitted(value.mode, data) ? t(`mode.${value.mode}Help`) : t('notPermitted')}>
          {(p) => (
            <Select {...p} value={value.mode} onChange={(e) => pick(e.target.value as AgentNetworkMode)}>
              {AGENT_NETWORK_MODES.map((mode) => (
                <option key={mode} value={mode} disabled={!allowed(mode)}>
                  {t(`mode.${mode}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {extras}
        {notes}
      </div>
    );

  return (
    <fieldset className="space-y-2" data-testid="network-access">
      <legend className="mb-1.5 text-sm font-medium">{t('legend')}</legend>
      <p className="text-xs text-muted">{t('help')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {AGENT_NETWORK_MODES.map((mode) => {
          const ok = allowed(mode);
          const Icon = ICON[mode];
          return (
            <label
              key={mode}
              className={cn(
                'flex flex-col gap-1 rounded-lg border bg-surface p-3 transition-colors',
                value.mode === mode ? 'border-accent ring-1 ring-accent/40' : 'border-border-faint',
                ok ? 'cursor-pointer hover:border-border' : 'cursor-not-allowed opacity-60',
              )}
            >
              <span className="flex items-center gap-2 text-sm font-medium">
                <input type="radio" name="network-access" value={mode} checked={value.mode === mode} disabled={!ok} onChange={() => pick(mode)} className="accent-[var(--color-accent)]" />
                <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                {t(`mode.${mode}`)}
              </span>
              <span className="text-xs text-muted">{t(`mode.${mode}Help`)}</span>
              {!ok && <span className="text-xs text-muted">{t('notPermitted')}</span>}
            </label>
          );
        })}
      </div>
      {query.isLoading && <p className="text-xs text-muted">{t('loading')}</p>}
      {extras}
      {notes}
    </fieldset>
  );
}

/** chip word and icon of an effective network */
function chip(access: AgentNetworkMode, restricted: boolean): { word: 'none' | 'allowlist' | 'allowlist_plus' | 'full' | 'open'; Icon: typeof Globe } {
  if (access === 'full') return { word: 'full', Icon: Globe };
  if (!restricted) return { word: 'open', Icon: Globe };
  return { word: access, Icon: ICON[access] };
}

function NetworkChip({ access, restricted, downgraded }: { access: AgentNetworkMode; restricted: boolean; downgraded: boolean }) {
  const { t } = networkMessages.useT();
  const { word, Icon } = chip(access, restricted);
  return (
    <Badge tone={downgraded ? 'warning' : 'neutral'} data-testid="network-chip">
      {!downgraded && <Icon aria-hidden />}
      {t(`chip.${word}`)}
      {downgraded && <span className="sr-only">: {t('chip.reduced')}</span>}
    </Badge>
  );
}

function lineOf(t: ReturnType<typeof networkMessages.useT>['t'], access: AgentNetworkMode, restricted: boolean, entries: number): string {
  if (access === 'full') return t('line.full');
  if (!restricted) return t('line.open');
  if (access === 'none') return t('line.none', { count: entries });
  if (access === 'allowlist_plus') return t('line.allowlist_plus', { count: entries });
  return t('line.allowlist', { count: entries });
}

/**
 * PLQ-558: why a restriction the agent page shows does not hold for runs on the server, mirroring
 * `agents/runner.ts`: the built-in runtime (SDK) has no egress proxy, so a default restriction (D55)
 * runs unrestricted and an explicit one refuses to start; Hive5 Core without an OS sandbox only sets
 * the proxy variables, which the agent can go around (HIVE5-CORE.md §9.7). null = nothing to add
 * (not restricted, not the server, a sandboxed server, or not known yet).
 */
export type ServerNetworkGap = 'open' | 'refused' | 'bypass';
export function serverNetworkGap(
  eff: Pick<AgentEffectiveEgress, 'restricted' | 'restrictedBy'>,
  target: string | null | undefined,
  runtime: AgentsRuntimeResponse | null | undefined,
): ServerNetworkGap | null {
  if (!eff.restricted || target !== 'server' || !runtime) return null;
  if (runtime.server === 'sdk') return eff.restrictedBy === 'default' ? 'open' : 'refused';
  // a server before PLQ-556 does not report its sandbox: treated as none (as `useServerSandbox`)
  if (runtime.server === 'core' && (runtime.sandbox ?? 'none') === 'none') return 'bypass';
  return null;
}

/** GET /api/agents/runtime, only while the agent's runs go to the server (null = unknown / no agents module) */
function useServerRuntime(enabled: boolean): AgentsRuntimeResponse | null {
  const q = useQuery({
    queryKey: ['agents', 'runtime', 'network'],
    queryFn: async (): Promise<AgentsRuntimeResponse | null> => {
      try {
        return await api.get<AgentsRuntimeResponse>('/api/agents/runtime');
      } catch {
        return null;
      }
    },
    enabled,
    staleTime: 60_000,
  });
  return q.data ?? null;
}

/**
 * The agent page: the agent's effective network for the next run (chip + one line), in `project` (the
 * project chosen in the top bar, with its override) or outside a project. `target` is the
 * runner the next run goes to (`server` | `my-device` | `device:<id>`); on the server without a
 * sandbox the line says the restriction does not hold there (PLQ-558, a neutral warning chip, D15).
 */
export function AgentNetworkSummary({
  agent,
  target,
  project = null,
}: {
  agent: Pick<AgentDetails, 'provider' | 'network'>;
  target?: string | null | undefined;
  project?: { id: string; name: string } | null;
}) {
  const { t } = networkMessages.useT();
  const supported = useServerCapability('agent-network') !== false;
  const { query } = useEgressSettings();
  const runtime = useServerRuntime(supported && target === 'server');
  if (!supported || !query.data) return null;
  const override = project ? (query.data.projects.find((p) => p.projectId === project.id) ?? null) : null;
  const eff = effectiveAgentEgress(query.data.org, override?.policy ?? null, { provider: agent.provider, network: agent.network ?? DEFAULT_AGENT_NETWORK });
  const where = !eff.restricted ? '' : !project ? t('line.orgOnly') : override ? t('line.inProject', { name: project.name }) : t('line.inProjectOrg', { name: project.name });
  // the response carries the defaults when the org never saved its settings; the server then counts
  // the restriction as the default one (D55), which the built-in runtime skips instead of refusing
  const restrictedBy = eff.restrictedBy === 'org' && query.data.updatedAt === null ? 'default' : eff.restrictedBy;
  const gap = serverNetworkGap({ restricted: eff.restricted, restrictedBy }, target, runtime);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted" data-testid="agent-network">
      <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
        <NetworkChip access={eff.access} restricted={eff.restricted} downgraded={eff.downgraded !== null} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {lineOf(t, eff.access, eff.restricted, eff.entries.length)} {eff.downgraded ? t('line.downgraded', { mode: t(`mode.${eff.requested}`) }) : where}
        </span>
      </div>
      {gap && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="agent-network-server">
          <Badge tone="warning">{t(gap === 'refused' ? 'server.chipRefused' : 'server.chip')}</Badge>
          <span className="min-w-0 [overflow-wrap:anywhere]">{t(`server.${gap}`)}</span>
        </p>
      )}
    </div>
  );
}

/**
 * The run page: the network the run got, as recorded when it started (nothing before PLQ-562).
 * D60 (b1, PLQ-577): an unattended start on a device is restricted whatever the agent asks for;
 * `forced` says so (recorded since PLQ-577; for older records `unattended` = the run started
 * unattended and was restricted). A forced run never shows "Full access".
 */
export function RunNetworkNote({ network, unattended = false }: { network: AgentRunNetwork | null | undefined; unattended?: boolean }) {
  const { t } = networkMessages.useT();
  if (!network) return null;
  const forced = network.restricted && (network.forced === true || unattended);
  const access: AgentNetworkMode = forced && network.access === 'full' ? 'allowlist' : network.access;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted sm:flex-row sm:items-center sm:gap-2" data-testid="run-network">
      <NetworkChip access={access} restricted={network.restricted} downgraded={network.downgraded !== null} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {lineOf(t, access, network.restricted, network.entries)} {network.downgraded ? t('line.downgraded', { mode: t(`mode.${network.requested}`) }) : ''}
        {forced && <span data-testid="run-network-forced">{` ${t('line.forced')}`}</span>}
      </span>
    </div>
  );
}
