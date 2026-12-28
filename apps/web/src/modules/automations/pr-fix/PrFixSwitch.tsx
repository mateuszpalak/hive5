import { GitPullRequest } from 'lucide-react';
import { DEFAULT_PR_FIX_ATTEMPTS, errorMessage, MAX_PR_FIX_ATTEMPTS } from '@hive/contracts';
import { formatDate, useSession, type ProjectSlotProps } from '@/shell';
import { Field, Select, Spinner, Switch, toast } from '@/ui';
import { usePrFixSwitch, useSetPrFixSwitch } from './api';
import { prFixMessages } from './pr-fix.messages';

const ATTEMPT_CHOICES = Array.from({ length: MAX_PR_FIX_ATTEMPTS }, (_, i) => i + 1);

export function PrFixSwitch({ projectId }: ProjectSlotProps) {
  const { t } = prFixMessages.useT();
  return (
    <section aria-label={t('title')} className="min-w-0 space-y-2 border-t border-line pt-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <GitPullRequest className="size-4 shrink-0 text-muted" aria-hidden />
        {t('title')}
      </h3>
      <PrFixSettings projectId={projectId} />
    </section>
  );
}

export function PrFixSettings({ projectId }: Pick<ProjectSlotProps, 'projectId'>) {
  const { t } = prFixMessages.useT();
  const { user } = useSession();
  const query = usePrFixSwitch(projectId);
  const save = useSetPrFixSwitch(projectId);
  const people = query.data?.people ?? [];
  const mine = people.find((p) => p.userId === user.id);
  const maxAttempts = mine?.maxAttempts ?? DEFAULT_PR_FIX_ATTEMPTS;
  const set = (input: { on: boolean; maxAttempts: number }) => save.mutate(input, { onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }) });
  return (
    <div className="min-w-0 space-y-2">
      {query.isLoading ? (
        <Spinner className="text-muted" />
      ) : !query.data ? (
        <p className="text-xs text-muted">{t('loadFailed')}</p>
      ) : (
        <>
          <div className="flex min-h-control-md items-center justify-between gap-3">
            <span className="text-sm">{t('switchLabel')}</span>
            <Switch label={t('switchLabel')} checked={Boolean(mine)} disabled={save.isPending} onChange={(on) => set({ on, maxAttempts })} />
          </div>
          <p className="text-xs text-muted">{t('switchHelp')}</p>
          {mine && (
            <Field label={t('maxAttempts')}>
              {(p) => (
                <Select {...p} value={String(maxAttempts)} disabled={save.isPending} onChange={(e) => set({ on: true, maxAttempts: Number(e.target.value) })}>
                  {ATTEMPT_CHOICES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {people.length === 0 ? (
            <p className="text-xs text-muted">{t('onForNobody')}</p>
          ) : (
            <div className="text-xs text-muted">
              <p>{t('onFor')}</p>
              <ul role="list" className="text-ink">
                {people.map((p) => (
                  <li key={p.userId}>{t('person', { name: p.name, date: formatDate(p.enabledAt), attempts: t('attemptsWord', { count: p.maxAttempts }) })}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
