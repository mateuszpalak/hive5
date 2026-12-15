import { useEffect, useRef, useState } from 'react';
import { Copy, Radar, TerminalSquare } from 'lucide-react';
import { normalizeServerUrl, platform } from '@/platform';
import { Button, Field, Input, Spinner, toast } from '@/ui';
import { firstRunMessages } from './messages';
import { SecretInput } from './SecretInput';
import { StepHeader } from './StepHeader';
import { clearPendingSetupToken, looksLikeSetupToken, savePendingSetupToken } from './setup-token';
import { VpsSshInstall } from './VpsSshInstall';

export const VPS_INSTALL_COMMAND = 'curl -fsSL https://hive5.run/server.sh | sudo sh';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function VpsStep({ onBack, onConnected, pollMs, ssh = platform.vps.available }: { onBack?: () => void; onConnected: () => void; pollMs: number; ssh?: boolean }) {
  const [mode, setMode] = useState<'ssh' | 'terminal'>(ssh ? 'ssh' : 'terminal');
  if (mode === 'ssh') return <VpsSshInstall onBack={onBack} onConnected={onConnected} onTerminal={() => setMode('terminal')} pollMs={pollMs} />;
  return <VpsTerminalSteps onBack={onBack} onConnected={onConnected} pollMs={pollMs} onSsh={ssh ? () => setMode('ssh') : undefined} />;
}

function VpsTerminalSteps({ onBack, onConnected, pollMs, onSsh }: { onBack?: (() => void) | undefined; onConnected: () => void; pollMs: number; onSsh?: () => void }) {
  const { t } = firstRunMessages.useT();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [checking, setChecking] = useState<{ url: string; attempt: number } | null>(null);
  const run = useRef<{ cancelled: boolean } | null>(null);

  useEffect(
    () => () => {
      if (run.current) run.current.cancelled = true;
    },
    [],
  );

  function cancel() {
    if (run.current) run.current.cancelled = true;
    run.current = null;
    setChecking(null);
  }

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setUrlError(null);
    setTokenError(null);
    let normalized: string;
    try {
      normalized = normalizeServerUrl(url);
    } catch {
      setUrlError(t('connect.badUrl'));
      return;
    }
    const setupToken = token.trim();
    if (setupToken && !looksLikeSetupToken(setupToken)) {
      setTokenError(t('vps.badToken'));
      return;
    }
    const current = { cancelled: false };
    run.current = current;
    for (let attempt = 1; !current.cancelled; attempt++) {
      setChecking({ url: normalized, attempt });
      try {
        await platform.probeServer(normalized);
        break;
      } catch {
        await sleep(pollMs);
      }
    }
    if (current.cancelled) return;
    if (setupToken) savePendingSetupToken(normalized, setupToken);
    else clearPendingSetupToken();
    try {
      await platform.setServerUrl(normalized);
      onConnected();
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : String(err));
      setChecking(null);
    }
  }

  function copy() {
    void navigator.clipboard.writeText(VPS_INSTALL_COMMAND).then(() => toast.success(t('vps.copied')));
  }

  return (
    <form onSubmit={check} className="space-y-5">
      <StepHeader title={onSsh ? t('vpsSsh.manualTitle') : t('vps.title')} onBack={onBack} disabled={Boolean(checking)} />
      <ol className="list-decimal space-y-4 pl-5 text-sm marker:text-muted">
        <li className="space-y-2">
          <p>{t('vps.step1')}</p>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-bg py-1 pr-1 pl-3">
            <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs whitespace-nowrap" data-testid="vps-command">
              {VPS_INSTALL_COMMAND}
            </code>
            <Button variant="ghost" size="sm" onClick={copy} icon={<Copy className="size-4" />}>
              {t('vps.copy')}
            </Button>
          </div>
        </li>
        <li>
          <p>{t('vps.step2')}</p>
        </li>
        <li>
          <p>{t('vps.step3')}</p>
        </li>
      </ol>
      <Field label={t('vps.address')} help={t('vps.addressHelp')} error={urlError}>
        {(p) => (
          <Input
            {...p}
            controlSize="xl"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://hive.example.com"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            disabled={Boolean(checking)}
            className="font-mono"
          />
        )}
      </Field>
      <Field label={t('vps.token')} help={t('vps.tokenHelp')} error={tokenError}>
        {(p) => <SecretInput {...p} autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="hive_setup_…" disabled={Boolean(checking)} />}
      </Field>
      {checking ? (
        <div className="space-y-3">
          <p aria-live="polite" className="flex items-start gap-2 text-sm text-muted">
            <Spinner className="mt-0.5 size-4 shrink-0 text-accent" />
            <span className="min-w-0 break-words">
              {t('vps.waiting', { url: checking.url })} {checking.attempt > 1 && <span className="tabular-nums">({t('vps.attempt', { count: checking.attempt })})</span>}
            </span>
          </p>
          <div className="flex justify-end">
            <Button variant="secondary" size="xl" className="max-sm:w-full" onClick={cancel}>
              {t('cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2 max-sm:flex-col-reverse max-sm:items-stretch">
          {onSsh && (
            <Button variant="ghost" size="xl" icon={<TerminalSquare className="size-4" />} onClick={onSsh}>
              {t('vpsSsh.backToSsh')}
            </Button>
          )}
          <Button type="submit" variant="primary" size="xl" icon={<Radar className="size-4" />}>
            {t('vps.check')}
          </Button>
        </div>
      )}
    </form>
  );
}
