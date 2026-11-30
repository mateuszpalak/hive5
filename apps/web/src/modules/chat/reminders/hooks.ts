import { useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Id, Reminder } from '@hive/contracts';
import { useSession } from '@/shell';
import { toast } from '@/ui';
import { chatApi, chatKeys, type ReminderWhen } from '../api';
import type { ChatMessage, ReminderListStatus } from '../types';
import { formatRemindAt } from './time';
import { chatReminderMessages } from './messages';

const { t: tr } = chatReminderMessages;

export function useReminders(status: ReminderListStatus) {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.reminders(org.id, status), queryFn: () => chatApi.reminders(status), staleTime: 30_000 });
}

/** due count (sidebar badge) + next pending time */
export function useReminderSummary() {
  const { org } = useSession();
  return useQuery({ queryKey: chatKeys.reminderSummary(org.id), queryFn: chatApi.reminderSummary, staleTime: 60_000, retry: false });
}

export function useInvalidateReminders() {
  const qc = useQueryClient();
  const { org } = useSession();
  return () => void qc.invalidateQueries({ queryKey: chatKeys.remindersAll(org.id) });
}

/** snooze / complete / delete with toasts */
export function useReminderActions() {
  const invalidate = useInvalidateReminders();
  const onError = (title: string) => (err: unknown) => toast.error(title, { description: (err as Error).message });
  const snooze = useMutation({
    mutationFn: ({ id, when }: { id: Id; when: ReminderWhen }) => chatApi.snoozeReminder(id, when),
    onSuccess: (r) => {
      invalidate();
      toast.success(tr('willRemind', { when: formatRemindAt(r.remindAt) }));
    },
    onError: onError(tr('snoozeFailed')),
  });
  const complete = useMutation({
    mutationFn: (id: Id) => chatApi.completeReminder(id),
    onSuccess: invalidate,
    onError: onError(tr('completeFailed')),
  });
  const reopen = useMutation({
    mutationFn: ({ id, when }: { id: Id; when: ReminderWhen }) => chatApi.snoozeReminder(id, when),
    onSuccess: invalidate,
    onError: onError(tr('reopenFailed')),
  });
  const remove = useMutation({
    mutationFn: (id: Id) => chatApi.deleteReminder(id),
    onSuccess: invalidate,
    onError: onError(tr('deleteFailed')),
  });
  return { snooze, complete, reopen, remove };
}

// ---- the create dialog (opened from a message menu or the reminders page) ------------------

export type ReminderDialogState = { mode: 'message'; message: ChatMessage } | { mode: 'note'; note?: string } | { mode: 'snooze'; reminder: Reminder } | null;

let dialog: ReminderDialogState = null;
const listeners = new Set<() => void>();

export function openReminderDialog(state: ReminderDialogState): void {
  dialog = state;
  listeners.forEach((l) => l());
}

export function useReminderDialog(): ReminderDialogState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dialog,
    () => null,
  );
}
