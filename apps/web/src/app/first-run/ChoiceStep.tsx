import type { KeyboardEvent, ReactNode } from 'react';
import { Cloud, Laptop, Link2 } from 'lucide-react';
import { Choice } from '@/ui';
import { firstRunMessages } from './messages';

export type FirstRunPath = 'connect' | 'local' | 'vps';

const PATHS: readonly FirstRunPath[] = ['connect', 'local', 'vps'];
const NEXT_KEYS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function Option({
  icon,
  title,
  body,
  meta,
  checked,
  unavailable,
  disabled,
  onPick,
  onKeyDown,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  meta: string;
  checked: boolean;
  unavailable?: boolean;
  disabled?: boolean;
  onPick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <Choice
      checked={checked}
      unavailable={unavailable}
      disabled={disabled}
      tabIndex={checked ? 0 : -1}
      onChange={onPick}
      onKeyDown={onKeyDown}
      className="h-full p-4 focus-visible:ring-2 focus-visible:ring-honey focus-visible:outline-none"
    >
      <span className="flex w-full items-center gap-2.5">
        <span className="grid size-8.5 place-items-center rounded-md bg-raised text-ink [&>svg]:size-4.5">{icon}</span>
        <span className="flex-1" />
        <span
          aria-hidden
          className={checked ? 'grid size-4 place-items-center rounded-full border-[1.5px] border-honey' : 'grid size-4 place-items-center rounded-full border-[1.5px] border-line-strong'}
        >
          {checked && <span className="size-[7px] rounded-full bg-honey" />}
        </span>
      </span>
      <span className="text-base font-semibold">{title}</span>
      <span className="text-muted sm:min-h-[2.4rem]">{body}</span>
      <span className="font-mono text-xs text-subtle">{meta}</span>
    </Choice>
  );
}

export function ChoiceStep({ value, localAvailable, disabled, onPick }: { value: FirstRunPath; localAvailable: boolean; disabled?: boolean; onPick: (path: FirstRunPath) => void }) {
  const { t } = firstRunMessages.useT();
  const usable = PATHS.filter((p) => p !== 'local' || localAvailable);
  const move = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = NEXT_KEYS[e.key];
    if (!step || disabled) return;
    e.preventDefault();
    const at = usable.indexOf(value);
    const to = usable[(at + step + usable.length) % usable.length]!;
    onPick(to);
    const radios = e.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios?.[PATHS.indexOf(to)]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={t('choice.label')} className="grid gap-3 sm:grid-cols-3">
      <Option
        icon={<Link2 />}
        title={t('choice.connect')}
        body={t('choice.connectBody')}
        meta={t('choice.connectMeta')}
        checked={value === 'connect'}
        disabled={disabled}
        onPick={() => onPick('connect')}
        onKeyDown={move}
      />
      <Option
        icon={<Laptop />}
        title={t('choice.local')}
        body={localAvailable ? t('choice.localBody') : t('choice.localUnavailable')}
        meta={localAvailable ? t('choice.localMeta') : t('choice.localMetaUnavailable')}
        checked={value === 'local'}
        unavailable={!localAvailable}
        disabled={disabled}
        onPick={() => onPick('local')}
        onKeyDown={move}
      />
      <Option
        icon={<Cloud />}
        title={t('choice.vps')}
        body={t('choice.vpsBody')}
        meta={t('choice.vpsMeta')}
        checked={value === 'vps'}
        disabled={disabled}
        onPick={() => onPick('vps')}
        onKeyDown={move}
      />
    </div>
  );
}
