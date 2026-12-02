import { Globe, GlobeLock, Unplug } from 'lucide-react';
import {
  AGENT_NETWORK_MODES,
  DEFAULT_AGENT_NETWORK,
  effectiveAgentEgress,
  providerEgressDomains,
  type AgentNetworkMode,
  type AgentNetworkSetting,
  type AgentRunNetwork,
  type EgressSettingsResponse,
} from '@hive/contracts';
import { useServerCapability } from '@/shell';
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
                'flex flex-col gap-1 rounded-lg border p-3 transition-colors',
                value.mode === mode ? 'border-accent bg-accent-soft/40' : 'border-border',
                ok ? 'cursor-pointer hover:bg-surface-2' : 'cursor-not-allowed opacity-60',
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

/** The agent page: the agent's effective network outside a project (chip + one line). */
export function AgentNetworkSummary({ agent }: { agent: Pick<AgentDetails, 'provider' | 'network'> }) {
  const { t } = networkMessages.useT();
  const supported = useServerCapability('agent-network') !== false;
  const { query } = useEgressSettings();
  if (!supported || !query.data) return null;
  const eff = effectiveAgentEgress(query.data.org, null, { provider: agent.provider, network: agent.network ?? DEFAULT_AGENT_NETWORK });
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted sm:flex-row sm:items-center sm:gap-2" data-testid="agent-network">
      <NetworkChip access={eff.access} restricted={eff.restricted} downgraded={eff.downgraded !== null} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {lineOf(t, eff.access, eff.restricted, eff.entries.length)} {eff.downgraded ? t('line.downgraded', { mode: t(`mode.${eff.requested}`) }) : eff.restricted ? t('line.orgOnly') : ''}
      </span>
    </div>
  );
}

/** The run page: the network the run got, as recorded when it started (nothing before PLQ-562). */
export function RunNetworkNote({ network }: { network: AgentRunNetwork | null | undefined }) {
  const { t } = networkMessages.useT();
  if (!network) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted sm:flex-row sm:items-center sm:gap-2" data-testid="run-network">
      <NetworkChip access={network.access} restricted={network.restricted} downgraded={network.downgraded !== null} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {lineOf(t, network.access, network.restricted, network.entries)} {network.downgraded ? t('line.downgraded', { mode: t(`mode.${network.requested}`) }) : ''}
      </span>
    </div>
  );
}
