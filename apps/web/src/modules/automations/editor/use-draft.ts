import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ApiError, useLeaveGuard } from '@/shell';
import { toast } from '@/ui';
import { errorMessage } from '@hive/contracts';
import { useOptions, useSaveAutomation } from '../api';
import { draftToInput, type Draft } from '../logic';
import { automationsMessages } from '../messages';

const { t: tr } = automationsMessages;

function saveErrorText(err: unknown): string {
  if (!(err instanceof ApiError)) return errorMessage(err);
  const issues = Array.isArray(err.details) ? (err.details as { message?: string }[]) : [];
  const text = issues
    .map((i) => i.message)
    .filter(Boolean)
    .slice(0, 3)
    .join(' · ');
  return text || err.message;
}

export function useDraft(start: Draft, id: string | undefined, onSaved?: () => void) {
  const navigate = useNavigate();
  const options = useOptions();
  const saving = useSaveAutomation();
  const [baseline] = useState(start);
  const [draft, setDraft] = useState(baseline);
  const [serverError, setServerError] = useState<string | null>(null);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(baseline), [draft, baseline]);
  const guard = useLeaveGuard(dirty);

  const save = async (ready: Draft) => {
    setServerError(null);
    try {
      const saved = await saving.mutateAsync({ id, input: draftToInput(ready) });
      toast.success(id ? tr('changesSaved') : tr('automationCreated'));
      guard.allowLeave();
      onSaved?.();
      void navigate({ to: '/automations/$automationId', params: { automationId: saved.id } });
    } catch (err) {
      const message = saveErrorText(err);
      setServerError(message);
      toast.error(tr('couldNotSave'), { description: message });
    }
  };

  return {
    baseline,
    draft,
    setDraft,
    update: (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch })),
    options: options.data,
    dirty,
    save,
    saving: saving.isPending,
    serverError,
    leaveDialog: guard.dialog,
    leave: () => void navigate(id ? { to: '/automations/$automationId', params: { automationId: id } } : { to: '/automations' }),
  };
}
