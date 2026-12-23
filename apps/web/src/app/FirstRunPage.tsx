import { useEffect, useState } from 'react';
import { DEFAULT_SERVER_URL, platform } from '@/platform';
import { Button } from '@/ui';
import { BrandGlow } from './brand/BrandBackdrop';
import { AppIcon } from './brand/AppIcon';
import { ChoiceStep, type FirstRunPath } from './first-run/ChoiceStep';
import { ConnectStep } from './first-run/ConnectStep';
import { savePendingInviteToken } from './first-run/invite-token';
import { LocalStep } from './first-run/LocalStep';
import { firstRunMessages } from './first-run/messages';
import { savePendingSetupToken } from './first-run/setup-token';
import { StepBusyContext } from './first-run/StepHeader';
import { VpsStep } from './first-run/VpsStep';

export function FirstRunPage({ onDone, onCancel, initial, pollMs = 3000 }: { onDone: () => void; onCancel?: () => void; initial?: string; pollMs?: number }) {
  const { t } = firstRunMessages.useT();
  const [path, setPath] = useState<FirstRunPath>('connect');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState(initial || DEFAULT_SERVER_URL);
  useEffect(
    () =>
      platform.onJoinLink((link) => {
        if (link.inviteToken) savePendingInviteToken(link.serverUrl, link.inviteToken);
        setUrl(link.serverUrl);
        setPath('connect');
      }),
    [],
  );
  useEffect(
    () =>
      platform.onSetupLink((link) => {
        savePendingSetupToken(link.serverUrl, link.token, 'link');
        setUrl(link.serverUrl);
        setPath('connect');
      }),
    [],
  );

  return (
    <div className="relative min-h-full overflow-x-hidden bg-bg text-ink safe-area-pad">
      <BrandGlow />
      <div className="titlebar-inset" data-tauri-drag-region />
      <main className="relative mx-auto flex w-full max-w-[55rem] flex-col items-center px-4 pt-6 pb-12 sm:pt-14">
        <AppIcon className="size-13" />
        <h1 className="mt-5 text-center text-2xl sm:text-3xl">{t('title')}</h1>
        <p className="mt-1.5 text-center text-base text-muted">{t('body')}</p>
        <div className="mt-9 w-full">
          <ChoiceStep value={path} localAvailable={platform.localServer.available} onPick={setPath} disabled={busy} />
        </div>
        <section aria-label={t(`choice.${path}`)} className="mt-4.5 w-full min-w-0 rounded-xl border border-line-strong bg-panel p-4">
          <StepBusyContext.Provider value={setBusy}>
            {path === 'connect' && <ConnectStep url={url} onUrl={setUrl} onConnected={onDone} />}
            {path === 'local' && <LocalStep onConnected={onDone} pollMs={pollMs} />}
            {path === 'vps' && <VpsStep onConnected={onDone} pollMs={pollMs} />}
          </StepBusyContext.Provider>
        </section>
        {onCancel && (
          <Button variant="ghost" className="mt-4" onClick={onCancel}>
            {t('cancel')}
          </Button>
        )}
      </main>
    </div>
  );
}
