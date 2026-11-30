import { Link } from '@tanstack/react-router';
import { Badge, Field, Select } from '@/ui';
import { useProviderStatus } from './api';
import type { ProviderInfo } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

/** Which program and account a provider's agents run on (shown under the provider picker). */
export const PROVIDER_RUNTIME: Record<string, string> = {
  claude: 'Claude Code CLI',
  codex: 'Codex CLI (codex app-server)',
};

/** The first model of a provider: what a provider switch selects (Claude ids mean nothing to Codex). */
export function defaultModelOf(provider: ProviderInfo | undefined, fallback: string): string {
  return provider?.models[0]?.id ?? fallback;
}

/** Account line: who pays for the agent's work with this provider and whether it is ready. */
export function ProviderAccountLine({ provider }: { provider: ProviderInfo }) {
  const status = useProviderStatus(provider.id, provider.available);
  const s = status.data;
  const runtime = PROVIDER_RUNTIME[provider.id] ?? provider.name;
  if (!provider.available) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" data-testid="provider-account">
      {status.isLoading ? (
        <span>{tr('provider.checking', { provider: provider.name })}</span>
      ) : s?.connected ? (
        <>
          <Badge tone="success">{tr('provider.connected')}</Badge>
          <span className="min-w-0 truncate">
            {runtime} · {s.account?.email ?? tr('provider.yourAccount')}
            {s.account?.plan && <> · {s.account.plan}</>}
          </span>
        </>
      ) : (
        <>
          <Badge tone="warning">{tr('provider.notConnected')}</Badge>
          <span className="min-w-0 text-pretty">
            {s?.error ?? tr('provider.noAccount', { provider: provider.name })}{' '}
            <Link to="/settings" search={{ tab: 'ai-accounts' } as never} className="font-medium text-accent-hover underline-offset-2 hover:underline dark:text-accent">
              {tr('provider.settingsLink')}
            </Link>
          </span>
        </>
      )}
      <span className="basis-full text-subtle">{tr('provider.runsAs', { runtime })}</span>
    </div>
  );
}

/**
 * Provider + model pickers of the agent forms. Switching the provider selects its first model, so
 * a Codex agent never keeps a Claude model id (and the other way round).
 */
export function ProviderModelFields({
  providers,
  provider,
  model,
  onChange,
  showProvider = true,
}: {
  providers: ProviderInfo[];
  provider: string;
  model: string;
  onChange: (patch: { provider?: string; model?: string }) => void;
  showProvider?: boolean;
}) {
  const current = providers.find((p) => p.id === provider);
  const list = current?.models ?? [{ id: model, label: model }];
  const models = list.some((m) => m.id === model) ? list : [...list, { id: model, label: model }];
  return (
    <>
      {showProvider && (
        <Field label={tr('provider.label')}>
          {(p) => (
            <Select
              {...p}
              value={provider}
              onChange={(e) => {
                const next = providers.find((x) => x.id === e.target.value);
                onChange({ provider: e.target.value, model: defaultModelOf(next, model) });
              }}
            >
              {providers.length === 0 && <option value={provider}>{provider}</option>}
              {providers.map((pr) => (
                <option key={pr.id} value={pr.id} disabled={!pr.available}>
                  {pr.name}
                  {pr.available ? (pr.status === 'experimental' ? tr('provider.experimental') : '') : tr('provider.soon')}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <Field label={tr('provider.model')}>
        {(p) => (
          <Select {...p} value={model} onChange={(e) => onChange({ model: e.target.value })}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {current && <div className="sm:col-span-2">{<ProviderAccountLine provider={current} />}</div>}
    </>
  );
}
