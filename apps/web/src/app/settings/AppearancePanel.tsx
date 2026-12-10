import { useId } from 'react';
import { Languages, Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';
import type { ThemePreference } from '@hive/contracts';
import { useTheme } from '@/lib/theme';
import { ListGroup, SettingRow, cn } from '@/ui';
import { parseLocalePreference, type LocalePreference } from '@/lib/i18n';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';

const THEMES: { id: ThemePreference; icon: LucideIcon }[] = [
  { id: 'system', icon: Monitor },
  { id: 'light', icon: Sun },
  { id: 'dark', icon: Moon },
];

export const LANGUAGES: { id: LocalePreference; label: () => string; icon: LucideIcon }[] = [
  { id: 'en', label: () => 'English', icon: Languages },
  { id: 'pl', label: () => 'Polski', icon: Languages },
  { id: 'system', label: () => settingsMessages.t('language.system'), icon: Monitor },
];

function ThemePicker({ labelledBy }: { labelledBy: string }) {
  const { updateSettings } = useSession();
  const [theme, setTheme] = useTheme();
  const { t } = settingsMessages.useT();
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
      {THEMES.map((th) => (
        <button
          key={th.id}
          type="button"
          role="radio"
          aria-checked={theme === th.id}
          onClick={() => {
            setTheme(th.id);
            void updateSettings({ theme: th.id });
          }}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors [&>svg]:size-4',
            theme === th.id ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
          )}
        >
          <th.icon aria-hidden />
          {t(`theme.${th.id}`)}
        </button>
      ))}
    </div>
  );
}

function LanguagePicker({ labelledBy, describedBy }: { labelledBy: string; describedBy: string }) {
  const { settings, updateSettings } = useSession();
  const current = parseLocalePreference(settings.locale) ?? 'en';
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
      {LANGUAGES.map((l) => (
        <button
          key={l.id}
          type="button"
          role="radio"
          aria-checked={current === l.id}
          lang={l.id === 'system' ? undefined : l.id}
          onClick={() => void updateSettings({ locale: l.id })}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors [&>svg]:size-4',
            current === l.id ? 'bg-surface font-medium text-fg shadow-raised ring-1 ring-border' : 'text-muted hover:text-fg',
          )}
        >
          <l.icon aria-hidden />
          {l.label()}
        </button>
      ))}
    </div>
  );
}

export function AppearancePanel() {
  const { t } = settingsMessages.useT();
  const themeId = useId();
  const languageId = useId();
  const languageHintId = useId();
  return (
    <ListGroup>
      <SettingRow title={t('theme.label')} titleId={themeId} control={<ThemePicker labelledBy={themeId} />} />
      <SettingRow
        title={t('language.label')}
        titleId={languageId}
        description={<span id={languageHintId}>{t('language.hint')}</span>}
        control={<LanguagePicker labelledBy={languageId} describedBy={languageHintId} />}
      />
    </ListGroup>
  );
}
