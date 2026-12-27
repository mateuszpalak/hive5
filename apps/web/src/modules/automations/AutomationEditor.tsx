import { useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, Braces } from 'lucide-react';
import { ApiError, RunWhereField, useBreadcrumbTail, useLeaveGuard, useSession } from '@/shell';
import { Button, EmptyState, Field, Input, Select, Spinner, Switch, Textarea, toast } from '@/ui';
import { useAutomation, useOptions, useSaveAutomation } from './api';
import { VariableChips } from './components';
import { TEMPLATES, draftFromAutomation, draftToInput, emptyDraft, validateDraft, variablesFor, type Draft, type TemplateId } from './logic';
import { automationsMessages } from './messages';
import { automationPageMessages } from './page.messages';
import { NeedsTaskWarning } from './NeedsTaskWarning';
import { AuthorityNote } from './detail/DefinitionPanel';
import { ActionCard, AddActionMenu } from './editor/ActionCard';
import { FilterEditor } from './editor/FilterEditor';
import { FieldErrorText, SectionHeading } from './editor/parts';
import { TriggerSection } from './editor/TriggerFields';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t: tr, rich } = automationsMessages;
const { t: tp } = automationPageMessages;

const AUTOMATION_FORM_ID = 'automation-form';

export function AutomationEditorPage() {
  const { automationId } = useParams({ strict: false }) as { automationId?: string };
  if (automationId) return <EditExisting id={automationId} />;
  return <Editor />;
}

function EditExisting({ id }: { id: string }) {
  const automation = useAutomation(id);
  if (automation.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!automation.data) return <EmptyState className="h-full" title={tr('automationNotFound')} description={optionalErrorMessage(automation.error)} />;
  return <Editor initial={draftFromAutomation(automation.data)} id={id} />;
}

function FormActions({ id, dirty, saving, onCancel }: { id: string | undefined; dirty: boolean; saving: boolean; onCancel: () => void }) {
  return (
    <>
      <Button variant="ghost" onClick={onCancel}>
        {tp('cancel')}
      </Button>
      <Button type="submit" form={AUTOMATION_FORM_ID} variant="primary" loading={saving} disabled={!!id && !dirty}>
        {id ? tr('save') : tr('createAutomation')}
      </Button>
    </>
  );
}

type Update = (patch: Partial<Draft>) => void;

function BasicsFields({ draft, update, errors }: { draft: Draft; update: Update; errors: Record<string, string> }) {
  const { user, projects, hasRole } = useSession();
  const options = useOptions();
  return (
    <>
      <Field label={tr('name')} error={errors['name']}>
        {(p) => <Input {...p} value={draft.name} onChange={(e) => update({ name: e.target.value })} placeholder={tr('eGDailyDigestAt')} data-autofocus />}
      </Field>
      <Field label={tr('description')} help={tr('optionalWhatItDoesAnd')}>
        {(p) => <Textarea {...p} value={draft.description} onChange={(e) => update({ description: e.target.value })} rows={2} />}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={tr('project')} help={tr('narrowsEventsToTheProject')}>
          {(p) => (
            <Select {...p} value={draft.projectId} onChange={(e) => update({ projectId: e.target.value })}>
              <option value="">{tr('wholeOrganization')}</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('runsOnBehalfOf')} help={draft.ownerId === user.id ? tr('agentsUseThisPersonS') : `${tr('agentsUseThisPersonS')} ${tp('ownerTurnsOn')}`}>
          {(p) => (
            <Select {...p} value={draft.ownerId} onChange={(e) => update({ ownerId: e.target.value })} disabled={!hasRole('admin')}>
              {(options.data?.members ?? [{ id: user.id, name: user.name, email: user.email }]).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.email}
                  {m.id === user.id ? ` (${tr('you')})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <RunWhereField value={draft.runWhere ?? null} onChange={(runWhere) => update({ runWhere })} authorId={draft.ownerId} disabled={draft.ownerId !== user.id && !hasRole('admin')} />
      <label className="flex items-center gap-3 text-sm">
        <Switch checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={tr('on')} />
        {tr('on')}
      </label>
    </>
  );
}

function ActionsSection({ draft, update, setDraft, errors }: { draft: Draft; update: Update; setDraft: (d: Draft) => void; errors: Record<string, string> }) {
  const options = useOptions();
  const variables = variablesFor(draft, options.data);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="automation-actions">
      <SectionHeading divided title={<span id="automation-actions">{tr('actions')}</span>} description={tr('runInOrderAnError')} />
      {draft.actions.length === 0 && (errors['actions'] ? <FieldErrorText text={errors['actions']} className="text-sm" /> : <p className="text-sm text-muted">{tr('addTheFirstAction')}</p>)}
      <ol className="space-y-3">
        {draft.actions.map((action, i) => (
          <ActionCard
            key={i}
            index={i}
            count={draft.actions.length}
            action={action}
            error={errors[`action.${i}`]}
            options={options.data}
            draft={draft}
            warning={<NeedsTaskWarning draft={draft} index={i} workflows={options.data?.workflows} onFix={setDraft} />}
            onChange={(a) => update({ actions: draft.actions.map((x, j) => (j === i ? a : x)) })}
            onRemove={() => update({ actions: draft.actions.filter((_, j) => j !== i) })}
            onMove={(dir) => {
              const next = [...draft.actions];
              const [moved] = next.splice(i, 1);
              next.splice(i + dir, 0, moved!);
              update({ actions: next });
            }}
          />
        ))}
      </ol>
      <div>
        <AddActionMenu disabled={draft.actions.length >= 10} onAdd={(action) => update({ actions: [...draft.actions, action] })} />
      </div>
      <div className="space-y-1.5">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
          <Braces className="size-3.5" aria-hidden /> {tr('variablesToUseInAction')}
        </p>
        <VariableChips variables={variables} />
        <p className="text-xs text-subtle">
          {rich('variablesHint', {
            result: <code className="font-mono">{'{{actions.0.result}}'}</code>,
            task: <code className="font-mono">{'{{task.id}}'}</code>,
            fallback: <code className="font-mono">{`{{issue.title | ${tr('fallbackWord')}}}`}</code>,
          })}
        </p>
      </div>
    </section>
  );
}

function DedupeSection({ draft, update }: { draft: Draft; update: Update }) {
  return (
    <section className="flex flex-col gap-3" aria-labelledby="automation-dedupe">
      <SectionHeading divided title={<span id="automation-dedupe">{tr('noDuplicates')}</span>} description={tr('aKeyHandledBeforeGives')} />
      <Field label={tr('deduplicationKey')} help={tr('emptyTheKeyTheIntegration')}>
        {(p) => <Input {...p} value={draft.dedupeKey} onChange={(e) => update({ dedupeKey: e.target.value })} placeholder={tr('eG', { example: '{{issue.id}}' })} className="font-mono text-sm" />}
      </Field>
      <AuthorityNote kind={draft.triggerKind} />
    </section>
  );
}

function Editor({ initial, id }: { initial?: Draft; id?: string }) {
  const { user, project } = useSession();
  const navigate = useNavigate();
  const options = useOptions();
  const save = useSaveAutomation();
  const [baseline] = useState<Draft>(() => {
    if (initial) return initial;
    const base = { ...emptyDraft(user.id), projectId: project?.id ?? '' };
    const template = new URLSearchParams(window.location.search).get('template') as TemplateId | null;
    return template && template in TEMPLATES ? TEMPLATES[template].apply(base) : base;
  });
  const [draft, setDraft] = useState<Draft>(baseline);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(baseline), [draft, baseline]);
  const guard = useLeaveGuard(dirty);
  useBreadcrumbTail(...(id ? [{ label: baseline.name, to: '/automations/$automationId', params: { automationId: id } }, tr('editAutomation')] : [tr('newAutomation')]));
  const leave = () => void navigate(id ? { to: '/automations/$automationId', params: { automationId: id } } : { to: '/automations' });
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = useMemo(() => validateDraft(draft), [draft]);
  const shown = submitted ? errors : {};
  const update: Update = (patch) => setDraft((d) => ({ ...d, ...patch }));

  async function submit() {
    setSubmitted(true);
    setServerError(null);
    if (Object.keys(errors).length) {
      toast.error(tr('fixTheMarkedFields'));
      return;
    }
    try {
      const saved = await save.mutateAsync({ id, input: draftToInput(draft) });
      toast.success(id ? tr('changesSaved') : tr('automationCreated'));
      guard.allowLeave();
      void navigate({ to: '/automations/$automationId', params: { automationId: saved.id } });
    } catch (err) {
      const message = err instanceof ApiError ? formatApiError(err) : errorMessage(err);
      setServerError(message);
      toast.error(tr('couldNotSave'), { description: message });
    }
  }

  const actions = <FormActions id={id} dirty={dirty} saving={save.isPending} onCancel={leave} />;
  const triggered = draft.triggerKind !== 'schedule';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        id={AUTOMATION_FORM_ID}
        className="min-h-0 flex-1 overflow-y-auto"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-7 px-4 py-4 sm:px-6 sm:py-6 sm:pb-12 xl:flex-row xl:px-10">
          <div className="flex min-w-0 flex-col gap-3.5 xl:w-[420px] xl:shrink-0">
            <div data-page-header className="flex items-start gap-2">
              <button
                type="button"
                onClick={leave}
                aria-label={tp('cancel')}
                className="-ml-1.5 grid size-control-md shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink md:hidden [&>svg]:size-4"
              >
                <ArrowLeft />
              </button>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-lg sm:text-xl">{id ? tr('editAutomation') : tr('newAutomation')}</h1>
                <p className="truncate text-sm text-muted">{draft.name || tr('triggerActions')}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
            </div>
            {serverError && <FieldErrorText text={serverError} className="text-sm" />}
            <BasicsFields draft={draft} update={update} errors={shown} />
            <TriggerSection draft={draft} update={update} options={options.data} errors={shown} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-5 xl:pt-[66px]">
            {triggered && <FilterEditor draft={draft} update={update} error={shown['filter']} variables={variablesFor(draft, options.data)} />}
            <ActionsSection draft={draft} update={update} setDraft={setDraft} errors={shown} />
            {triggered && <DedupeSection draft={draft} update={update} />}
            <div className="flex items-center justify-end gap-2 md:hidden">{actions}</div>
          </div>
        </div>
      </form>
      {guard.dialog}
    </div>
  );
}

function formatApiError(err: ApiError): string {
  const issues = Array.isArray(err.details) ? (err.details as { path?: (string | number)[]; message?: string }[]) : [];
  if (!issues.length) return err.message;
  return (
    issues
      .map((i) => i.message)
      .filter(Boolean)
      .slice(0, 3)
      .join(' · ') || err.message
  );
}
