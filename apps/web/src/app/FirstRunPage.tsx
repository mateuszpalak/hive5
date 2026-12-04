import { useEffect, useState } from 'react';
import { DEFAULT_SERVER_URL, platform } from '@/platform';
import { Button } from '@/ui';
import { ChoiceStep, type FirstRunPath } from './first-run/ChoiceStep';
import { ConnectStep } from './first-run/ConnectStep';
import { LocalStep } from './first-run/LocalStep';
import { firstRunMessages } from './first-run/messages';
import { savePendingSetupToken } from './first-run/setup-token';
import { VpsStep } from './first-run/VpsStep';
import { Logo } from './Logo';

type Step = 'choice' | FirstRunPath;

/**
 * Native apps only: choose the Hive5 server before signing in (PLQ-527, D50): connect to an
 * existing one, run one on this computer (desktop, Docker) or set one up on a VPS.
 *
 * Every path ends in `onDone` once the server URL is saved; the caller reloads the page (the
 * desktop webview's CSP is built per load from the saved server, PLQ-420). The sign-in page that
 * follows creates the first admin when the server still needs one, else it signs in.
 */
export function FirstRunPage({ onDone, onCancel, initial, pollMs = 3000 }: { onDone: () => void; onCancel?: () => void; initial?: string; pollMs?: number }) {
  const { t } = firstRunMessages.useT();
  const [step, setStep] = useState<Step>('choice');
  const [url, setUrl] = useState(initial || DEFAULT_SERVER_URL);
  // PLQ-477: an invite link (hive5://join?server=…) fills in the team's server
  useEffect(
    () =>
      platform.onJoinLink((joined) => {
        setUrl(joined);
        setStep('connect');
      }),
    [],
  );
  // PLQ-583 (D64): the installer's hive5://setup link fills in the server; the sign-in page after
  // connecting finds the token for that server (only for that server: an edited address asks again)
  useEffect(
    () =>
      platform.onSetupLink((link) => {
        savePendingSetupToken(link.serverUrl, link.token, 'link');
        setUrl(link.serverUrl);
        setStep('connect');
      }),
    [],
  );

  const back = () => setStep('choice');

  return (
    <div className="grid min-h-full place-items-center bg-honeycomb p-4 safe-area-pad">
      <div className="w-full max-w-lg min-w-0 space-y-6 rounded-2xl border border-border bg-surface p-5 shadow-pop sm:p-8">
        {step === 'choice' && (
          <>
            <div className="flex items-center gap-3">
              <Logo className="size-10 shrink-0" />
              <div>
                <h1 className="font-display text-xl font-extrabold">{t('title')}</h1>
                <p className="text-sm text-muted">{t('body')}</p>
              </div>
            </div>
            <ChoiceStep localAvailable={platform.localServer.available} onPick={setStep} />
            {onCancel && (
              <Button variant="ghost" className="w-full" onClick={onCancel}>
                {t('cancel')}
              </Button>
            )}
          </>
        )}
        {step === 'connect' && <ConnectStep url={url} onUrl={setUrl} onBack={back} onConnected={onDone} />}
        {step === 'local' && <LocalStep onBack={back} onConnected={onDone} pollMs={pollMs} />}
        {step === 'vps' && <VpsStep onBack={back} onConnected={onDone} pollMs={pollMs} />}
      </div>
    </div>
  );
}
