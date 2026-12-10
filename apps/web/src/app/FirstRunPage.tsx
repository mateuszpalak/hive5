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

export function FirstRunPage({ onDone, onCancel, initial, pollMs = 3000 }: { onDone: () => void; onCancel?: () => void; initial?: string; pollMs?: number }) {
  const { t } = firstRunMessages.useT();
  const [step, setStep] = useState<Step>('choice');
  const [url, setUrl] = useState(initial || DEFAULT_SERVER_URL);
  useEffect(
    () =>
      platform.onJoinLink((joined) => {
        setUrl(joined);
        setStep('connect');
      }),
    [],
  );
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
