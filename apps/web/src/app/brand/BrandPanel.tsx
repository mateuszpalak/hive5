import { platform } from '@/platform';
import { BEE_HUES, cn } from '@/ui';
import { BrandPanelBackdrop } from './BrandBackdrop';
import { BrandBee } from './BrandBee';
import { LogoTile } from './LogoTile';
import { brandMessages } from './messages';

const BEES = [
  { key: 'login.bee.triager', hue: BEE_HUES[1], big: false },
  { key: 'login.bee.reviewer', hue: BEE_HUES[0], big: true },
  { key: 'login.bee.qa', hue: BEE_HUES[2], big: false },
] as const;

export function BrandPanel() {
  const { t } = brandMessages.useT();
  return (
    <section aria-hidden className="relative hidden w-[clamp(26rem,44vw,40rem)] shrink-0 flex-col justify-between overflow-hidden border-r border-line bg-panel p-12 lg:flex">
      <BrandPanelBackdrop />
      <div className="relative flex items-center gap-2.5">
        <LogoTile className="size-[1.875rem]" />
        <span className="text-base font-semibold">Hive5</span>
      </div>
      <div className="relative flex items-end justify-center gap-[1.125rem]">
        {BEES.map((bee) => (
          <span key={bee.key} className="flex flex-col items-center gap-2.5">
            <span className={cn('grid place-items-center rounded-3xl border border-line-strong bg-bg', bee.big ? 'size-34' : 'size-24')}>
              <BrandBee hue={bee.hue} className={bee.big ? 'size-23' : 'size-15'} />
            </span>
            <span className="text-small text-muted">{t(bee.key)}</span>
          </span>
        ))}
      </div>
      <div className="relative max-w-[27.5rem]">
        <p className="text-2xl font-semibold text-balance">{t('login.headline')}</p>
        <p className="mt-2 text-base text-muted">{t('login.lead')}</p>
      </div>
    </section>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export function ServerLine({ failed, onChange }: { failed: boolean; onChange?: (() => void) | undefined }) {
  const { t } = brandMessages.useT();
  return (
    <div className="flex min-w-0 items-center gap-2 text-muted">
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', failed ? 'bg-danger' : 'bg-done')} />
      <span className="sr-only">{t('login.server')}</span>
      <span className="min-w-0 truncate font-mono text-small">{hostOf(platform.serverUrl())}</span>
      {onChange && (
        <button
          type="button"
          onClick={onChange}
          className="shrink-0 rounded-xs text-muted underline underline-offset-3 hover:text-ink focus-visible:ring-2 focus-visible:ring-honey focus-visible:outline-none"
        >
          {t('login.change')}
        </button>
      )}
    </div>
  );
}
