import { RESUME_WINDOWS, runEndOf, type ResumeWindow, type RunEndMode, type UserSettings } from '@hive/contracts';
import { useServerCapability, useSession } from '@/shell';
import { Choice, Field, ListSection, Select, toast } from '@/ui';
import { continueMessages } from './continue.messages';

const { t } = continueMessages;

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
    <ListSection title={t('settings.title')} description={supported ? t('settings.description') : t('settings.unsupported')}>
      <div className="space-y-4">
        <div role="radiogroup" aria-label={t('settings.modeLabel')} className="grid gap-2 sm:grid-cols-2">
          {modes.map((m) => (
            <Choice key={m.id} checked={current.mode === m.id} unavailable={!supported} onChange={() => save({ mode: m.id })}>
              <span className="text-sm font-semibold">{m.label}</span>
              <span className="-mt-1.5 text-small text-muted">{m.hint}</span>
            </Choice>
          ))}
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
    </ListSection>
  );
}
