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
import { Badge, cn, Field, Select } from '@/ui';
import { EntryAdder, EntryChips, useEgressSettings } from './egress';
import { networkMessages } from './network.messages';
import type { AgentDetails } from './types';

const ICON: Record<AgentNetworkMode, typeof Globe> = { none: Unplug, allowlist: GlobeLock, allowlist_plus: GlobeLock, full: Globe };

function permitted(mode: AgentNetworkMode, data: EgressSettingsResponse | undefined): boolean {
  if (!data) return true;
  if (mode === 'full') return Boolean(data.org.agentFullAccess);
  if (mode === 'allowlist_plus') return Boolean(data.org.agentExtraDomains);
  return true;
}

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
  saved?: AgentNetworkSetting | undefined;
  compact?: boolean;
}) {
  const { t } = networkMessages.useT();
  const query = useEgressSettings();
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

export function useNetworkSettingNote({ mode }: AgentNetworkSetting): string | null {
  const { t } = networkMessages.useT();
  const { data } = useEgressSettings();
  if (mode === DEFAULT_AGENT_NETWORK.mode) return null;
  return t(permitted(mode, data) ? 'exception' : 'exceptionNotPermitted', { access: t(`chip.${mode}`) });
}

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

interface AgentNetworkPlace {
  agent: Pick<AgentDetails, 'provider' | 'network'>;
  project?: { id: string; name: string } | null;
}

function useAgentEgress({ agent, project = null }: AgentNetworkPlace) {
  const { data } = useEgressSettings();
  if (!data) return null;
  const override = project ? (data.projects.find((p) => p.projectId === project.id) ?? null) : null;
  return { override, eff: effectiveAgentEgress(data.org, override?.policy ?? null, { provider: agent.provider, network: agent.network ?? DEFAULT_AGENT_NETWORK }) };
}

export function useAgentNetworkException(place: AgentNetworkPlace): string | null {
  const { t } = networkMessages.useT();
  const eff = useAgentEgress(place)?.eff;
  if (!eff) return null;
  if (eff.downgraded) return t('exception', { access: t('chip.reduced') });
  const { word } = chip(eff.access, eff.restricted);
  return word === 'allowlist' ? null : t('exception', { access: t(`chip.${word}`) });
}

export function AgentNetworkSummary({ agent, project = null }: AgentNetworkPlace) {
  const { t } = networkMessages.useT();
  const egress = useAgentEgress({ agent, project });
  if (!egress) return null;
  const { eff, override } = egress;
  const where = !eff.restricted ? '' : !project ? t('line.orgOnly') : override ? t('line.inProject', { name: project.name }) : t('line.inProjectOrg', { name: project.name });
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted" data-testid="agent-network">
      <div className="flex min-w-0 flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
        <NetworkChip access={eff.access} restricted={eff.restricted} downgraded={eff.downgraded !== null} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {lineOf(t, eff.access, eff.restricted, eff.entries.length)} {eff.downgraded ? t('line.downgraded', { mode: t(`mode.${eff.requested}`) }) : where}
        </span>
      </div>
    </div>
  );
}

function accessOfRun(network: AgentRunNetwork, unattended: boolean): { access: AgentNetworkMode; forced: boolean } {
  const forced = network.restricted && (network.forced === true || unattended);
  return { access: forced && network.access === 'full' ? 'allowlist' : network.access, forced };
}

export function networkWord(network: AgentRunNetwork | null | undefined, unattended: boolean): string | null {
  if (!network) return null;
  const { word } = chip(accessOfRun(network, unattended).access, network.restricted);
  return word === 'allowlist' && network.downgraded === null ? null : networkMessages.t(`chip.${word}`);
}

export function RunNetworkNote({ network, unattended = false }: { network: AgentRunNetwork | null | undefined; unattended?: boolean }) {
  const { t } = networkMessages.useT();
  if (!network) return null;
  const { access, forced } = accessOfRun(network, unattended);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-xs text-muted sm:flex-row sm:items-center sm:gap-2" data-testid="run-network">
      <NetworkChip access={access} restricted={network.restricted} downgraded={network.downgraded !== null} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {lineOf(t, access, network.restricted, network.entries)} {network.downgraded ? t('line.downgraded', { mode: t(`mode.${network.requested}`) }) : ''}
        {forced && <span data-testid="run-network-forced">{` ${t('line.forced')}`}</span>}
      </span>
    </div>
  );
}
