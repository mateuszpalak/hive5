import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlarmClock, CalendarClock } from 'lucide-react';
import { Button, cn, Dialog, Field, Input, Textarea, toast } from '@/ui';
import { chatApi, type ReminderWhen } from '../api';
import { previewOf } from './preview';
import { openReminderDialog, useInvalidateReminders, useReminderDialog } from './hooks';
import { formatRemindAt, fromLocalInput, presetLabel, presetWhen, QUICK_PRESETS, toLocalInput, userTimeZone, type QuickPreset } from './time';
import { chatReminderMessages } from './messages';

const { t: tr } = chatReminderMessages;

/**
 * "Remind me later" (PLAN §15.1 p.2): presets (in the person's time zone) or a chosen date,
 * on a message or as a plain note; also used to snooze ("Snooze") an existing reminder.
 * Mounted once (ChatDialogs); opened with `openReminderDialog`.
 */
export function ReminderDialog() {
  const state = useReminderDialog();
  const invalidate = useInvalidateReminders();
  const [note, setNote] = useState('');
  const [choice, setChoice] = useState<QuickPreset | 'custom'>('1h');
  const [custom, setCustom] = useState('');
  const open = state !== null;
  const close = () => openReminderDialog(null);

  useEffect(() => {
    if (!state) return;
    setNote(state.mode === 'snooze' ? state.reminder.note : state.mode === 'note' ? (state.note ?? '') : '');
    setChoice(state.mode === 'note' ? 'tomorrow' : '1h');
    const inAnHour = new Date(Date.now() + 3_600_000);
    inAnHour.setMinutes(0, 0, 0);
    setCustom(toLocalInput(inAnHour));
  }, [state]);

  const now = useMemo(() => new Date(), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const customIso = choice === 'custom' ? fromLocalInput(custom) : null;
  const customError = choice === 'custom' && (!customIso ? tr('dialog.pickDate') : new Date(customIso).getTime() <= Date.now() ? tr('dialog.pickFuture') : null);
  const when: ReminderWhen | null = choice === 'custom' ? (customIso && !customError ? { remindAt: customIso } : null) : presetWhen(choice, userTimeZone());
  const noteRequired = state?.mode === 'note';
  const canSave = when !== null && (!noteRequired || note.trim().length > 0);

  const save = useMutation({
    mutationFn: async () => {
      if (!state || !when) throw new Error(tr('dialog.pickWhen'));
      if (state.mode === 'snooze') {
        const r = await chatApi.snoozeReminder(state.reminder.id, when);
        if (note.trim() !== state.reminder.note) return chatApi.updateReminder(r.id, { note: note.trim() });
        return r;
      }
      if (state.mode === 'note') return chatApi.createReminder({ target: { kind: 'note' }, note: note.trim(), ...when });
      const m = state.message;
      return chatApi.createReminder({ target: { kind: 'message', channelId: m.channelId, messageId: m.id, threadId: m.threadId }, note: note.trim(), ...when });
    },
    onSuccess: (r) => {
      invalidate();
      toast.success(tr('willRemind', { when: formatRemindAt(r.remindAt) }), { description: state?.mode === 'snooze' ? tr('dialog.snoozed') : tr('dialog.findIt') });
      close();
    },
    onError: (err) => toast.error(tr('dialog.saveFailed'), { description: (err as Error).message }),
  });

  const title = state?.mode === 'snooze' ? tr('dialog.snoozeTitle') : state?.mode === 'note' ? tr('dialog.noteTitle') : tr('dialog.messageTitle');
  const quoted = state?.mode === 'message' ? previewOf(state.message.body) : state?.mode === 'snooze' ? (state.reminder.preview?.excerpt ?? null) : null;

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      description={tr('dialog.private')}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {tr('dialog.cancel')}
          </Button>
          <Button variant="primary" icon={<AlarmClock className="size-4" />} disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>
            {state?.mode === 'snooze' ? tr('dialog.snooze') : tr('dialog.remind')}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSave) save.mutate();
        }}
      >
        {quoted && <blockquote className="line-clamp-3 rounded-lg border-l-2 border-accent bg-surface-2 px-3 py-2 text-sm text-muted">{quoted}</blockquote>}
        <div role="radiogroup" aria-label={tr('dialog.when')} className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {QUICK_PRESETS.map((p) => {
            const { label, hint } = presetLabel(p, now);
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={choice === p}
                onClick={() => setChoice(p)}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors',
                  choice === p ? 'border-accent bg-accent-soft/50 dark:bg-accent/10' : 'border-border hover:bg-surface-2',
                )}
              >
                <span className="font-medium">{label}</span>
                <span className="text-xs text-subtle">{hint}</span>
              </button>
            );
          })}
          <button
            type="button"
            role="radio"
            aria-checked={choice === 'custom'}
            onClick={() => setChoice('custom')}
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors',
              choice === 'custom' ? 'border-accent bg-accent-soft/50 dark:bg-accent/10' : 'border-border hover:bg-surface-2',
            )}
          >
            <CalendarClock className="size-4 text-muted" />
            <span className="font-medium">{tr('dialog.custom')}</span>
          </button>
        </div>
        {choice === 'custom' && (
          <Field label={tr('dialog.dateTime')} {...(customError ? { error: customError } : {})}>
            {(p) => <Input {...p} type="datetime-local" value={custom} min={toLocalInput(new Date())} onChange={(e) => setCustom(e.target.value)} />}
          </Field>
        )}
        <Field label={noteRequired ? tr('dialog.what') : tr('dialog.note')}>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={noteRequired ? tr('dialog.whatPlaceholder') : tr('dialog.notePlaceholder')}
              {...(noteRequired ? { 'data-autofocus': true } : {})}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
