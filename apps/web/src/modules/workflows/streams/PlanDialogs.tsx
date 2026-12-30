import { useState } from 'react';
import { WORK_STREAM_LIMITS, workStreamPlanTaskSchema, type WorkStreamDetail, type WorkStreamTaskView } from '@hive/contracts';
import { Button, Dialog, Field, Input, Select, Textarea } from '@/ui';
import { planTasksOf, useStreamOptions, type StreamActions } from './api';
import { newTaskKey, possibleDependencies, withTask } from './logic';
import { streamsMessages } from './messages';

const { t } = streamsMessages;

export function ReplanDialog({ action, onClose }: { action: StreamActions; onClose: () => void }) {
  const [instruction, setInstruction] = useState('');
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('changePlan')}
      size="form"
      persistent={!!instruction.trim()}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!instruction.trim()}
            loading={action.isPending}
            onClick={() => action.mutate({ path: 'replan', body: { instruction: instruction.trim() } }, { onSuccess: onClose })}
          >
            {t('askForPlan')}
          </Button>
        </>
      }
    >
      <Field label={t('replanField')} help={`${t('replanHelp')} ${t('replanCost')}`}>
        {(p) => <Textarea {...p} rows={5} maxLength={WORK_STREAM_LIMITS.instruction} value={instruction} onChange={(e) => setInstruction(e.target.value)} data-autofocus />}
      </Field>
    </Dialog>
  );
}

export function TaskDialog({ stream, task, action, onClose }: { stream: WorkStreamDetail; task: WorkStreamTaskView | null; action: StreamActions; onClose: () => void }) {
  const options = useStreamOptions(stream.projectId).data;
  const tasks = planTasksOf(stream);
  const [baseHash] = useState(stream.plan?.hash ?? '');
  const [draft, setDraft] = useState({
    title: task?.title ?? '',
    description: task?.description ?? '',
    criteria: task?.acceptanceCriteria.join('\n') ?? '',
    agentId: task?.agentId ?? '',
    repoId: task?.repoId ?? '',
    dependsOn: task?.dependsOn ?? [],
  });
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const parsed = workStreamPlanTaskSchema.safeParse({
    key:
      task?.key ??
      newTaskKey(
        draft.title,
        tasks.map((x) => x.key),
      ),
    title: draft.title,
    description: draft.description,
    acceptanceCriteria: draft.criteria
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    dependsOn: draft.dependsOn,
    agentId: draft.agentId,
    repoId: draft.repoId || null,
  });
  const needsRepo = !!options?.repos.length && !draft.repoId;
  const candidates = possibleDependencies(tasks, task?.key ?? null);
  return (
    <Dialog
      open
      onClose={onClose}
      title={task ? t('editTask') : t('addTask')}
      description={t('editHint')}
      size="lg"
      persistent
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!parsed.success || needsRepo}
            loading={action.isPending}
            onClick={() => parsed.success && action.mutate({ path: 'plan', body: { baseHash, tasks: withTask(tasks, parsed.data) } }, { onSuccess: onClose })}
          >
            {t('save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('titleField')}>{(p) => <Input {...p} maxLength={WORK_STREAM_LIMITS.title} value={draft.title} onChange={(e) => set({ title: e.target.value })} data-autofocus />}</Field>
        <Field label={t('descriptionField')}>
          {(p) => <Textarea {...p} rows={4} maxLength={WORK_STREAM_LIMITS.description} value={draft.description} onChange={(e) => set({ description: e.target.value })} />}
        </Field>
        <Field label={t('criteriaField')}>{(p) => <Textarea {...p} rows={3} value={draft.criteria} onChange={(e) => set({ criteria: e.target.value })} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('agentField')}>
            {(p) => (
              <Select {...p} value={draft.agentId} onChange={(e) => set({ agentId: e.target.value })}>
                <option value="">{t('pickAgent')}</option>
                {options?.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {!!options?.repos.length && (
            <Field label={t('repoField')}>
              {(p) => (
                <Select {...p} value={draft.repoId} onChange={(e) => set({ repoId: e.target.value })}>
                  <option value="">{t('pickRepo')}</option>
                  {options.repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
        </div>
        <fieldset>
          <legend className="mb-1.5 text-small font-medium">{t('dependsField')}</legend>
          {candidates.length === 0 && <p className="text-small text-muted">{t('dependsNone')}</p>}
          {candidates.map((c) => (
            <label key={c.key} className="flex min-h-control-md items-center gap-2 text-sm pointer-coarse:min-h-touch">
              <input
                type="checkbox"
                className="size-4 accent-honey"
                checked={draft.dependsOn.includes(c.key)}
                onChange={(e) => set({ dependsOn: e.target.checked ? [...draft.dependsOn, c.key] : draft.dependsOn.filter((d) => d !== c.key) })}
              />
              <span className="min-w-0">{c.title}</span>
            </label>
          ))}
        </fieldset>
      </div>
    </Dialog>
  );
}
