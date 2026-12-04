import { Check } from 'lucide-react';
import { RESUME_WINDOWS, runEndOf, type ResumeWindow, type RunEndMode, type UserSettings } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Card, CardHeader, Field, Select, cn, toast } from '@/ui';
import { continueMessages } from './continue.messages';

const { t } = continueMessages;

/**
 * PLQ-617 (D67 b1 c1): Settings → Agents → "When a run ends": the default of the "Wait for me"
 * switch at the start (ends by itself unless the person changes it) and how long the session and
 * folder stay on their device for "Add instruction" (1 h / 24 h / 7 days).
 */
export function RunEndPanel() {
  const { settings, updateSettings } = useSession();
  const supported = useServerCapability('run-resume-window') === true;
  const current = runEndOf(settings);
  const save = (patch: NonNullable<UserSettings['runEnd']>) =>
    void updateSettings({ runEnd: { ...current, ...patch } }).catch((err: unknown) => toast.error(t('settings.saveFailed'), { description: err instanceof Error ? err.message : String(err) }));
  const modes: { id: RunEndMode; label: string; hint: string }[] = [
    { id: 'end', label: t('settings.mode.end'), hint: t('settings.mode.endHint') },
    { id: 'wait', label: t('settings.mode.wait'), hint: t('settings.mode.waitHint') },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('settings.title')} description={supported ? t('settings.description') : t('settings.unsupported')} />
        <div className="space-y-4 p-4">
          <div role="radiogroup" aria-label={t('settings.modeLabel')} className="grid gap-2 sm:grid-cols-2">
            {modes.map((m) => {
              const on = current.mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={!supported}
                  onClick={() => save({ mode: m.id })}
                  className={cn(
                    'flex min-h-control-lg flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60',
                    on ? 'border-accent/60 bg-accent-soft/60 dark:bg-accent/15' : 'border-border bg-surface hover:bg-surface-2',
                  )}
                >
                  <span className="flex w-full items-center gap-2 text-sm font-semibold">
                    {m.label}
                    {on && <Check className="ml-auto size-4 text-accent-hover dark:text-accent" aria-hidden />}
                  </span>
                  <span className="text-xs text-muted">{m.hint}</span>
                </button>
              );
            })}
          </div>
          <Field label={t('settings.window')} help={t('settings.windowHelp')}>
            {(p) => (
              <Select {...p} value={current.window} disabled={!supported} onChange={(e) => save({ window: e.target.value as ResumeWindow })} className="w-full sm:w-60">
                {RESUME_WINDOWS.map((w) => (
                  <option key={w} value={w}>
                    {t(`settings.window.${w}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </Card>
    </div>
  );
}
