import type { ReactNode } from 'react';
import { ChevronRight, Cloud, Laptop, Server } from 'lucide-react';
import { cn } from '@/ui';
import { firstRunMessages } from './messages';

export type FirstRunPath = 'connect' | 'local' | 'vps';

function Option({ icon, title, body, onClick, disabled }: { icon: ReactNode; title: string; body: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex min-h-control-lg w-full items-start gap-3 rounded-xl border border-border bg-surface p-4 text-left transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
        disabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-2',
      )}
    >
      <span className="mt-0.5 shrink-0 text-muted [&>svg]:size-5">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-sm text-muted">{body}</span>
      </span>
      {!disabled && <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />}
    </button>
  );
}

/** PLQ-527 (D50): connect to a server, run one on this computer, or set one up on a VPS. */
export function ChoiceStep({ localAvailable, onPick }: { localAvailable: boolean; onPick: (path: FirstRunPath) => void }) {
  const { t } = firstRunMessages.useT();
  return (
    <div className="space-y-3">
      <Option icon={<Server />} title={t('choice.connect')} body={t('choice.connectBody')} onClick={() => onPick('connect')} />
      <Option icon={<Laptop />} title={t('choice.local')} body={localAvailable ? t('choice.localBody') : t('choice.localUnavailable')} onClick={() => onPick('local')} disabled={!localAvailable} />
      <Option icon={<Cloud />} title={t('choice.vps')} body={t('choice.vpsBody')} onClick={() => onPick('vps')} />
    </div>
  );
}
