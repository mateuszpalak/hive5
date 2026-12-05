import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, Bot, Braces, CalendarClock, ListChecks, MessageSquare, Plus, Trash2, Workflow, X, XCircle } from 'lucide-react';
import { ApiError, formatDateParts, RunWhereField, useLeaveGuard, useSession } from '@/shell';
import { Button, EmptyState, Field, FormHeader, Input, ListSection, Select, SettingsWell, Spinner, Switch, Textarea, cn, toast } from '@/ui';
import { useAutomation, useOptions, useSaveAutomation, useSchedulePreview } from './api';
import { EntityPicker, OptionTiles, TriggerIcon, VariableChips, optionTileClass } from './components';
import {
  ACTION_LABEL,
  FILTER_OPS,
  PRIORITY_LABEL,
  TEMPLATES,
  TRIGGER_LABEL,
  CATCH_UP_OPTIONS,
  describeIntervalSeconds,
  draftFromAutomation,
  draftToInput,
  draftTrigger,
  emptyAction,
  emptyDraft,
  filterJsonMessage,
  filterToRows,
  parseFilterJson,
  validateDraft,
  variablesFor,
  type Draft,
  type FilterOp,
  type TemplateId,
} from './logic';
import type { ActionKind, AutomationActionDef, AutomationOptions, SchedulePreset, TriggerKind } from './types';
import { automationsMessages } from './messages';

const { t: tr, rich } = automationsMessages;

const ACTION_ICONS: Record<ActionKind, typeof Bot> = { run_agent: Bot, run_workflow: Workflow, create_task: ListChecks, post_message: MessageSquare };

/** /automations/new and /automations/$automationId/edit */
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
  if (!automation.data) return <EmptyState className="h-full" title={tr('automationNotFound')} description={(automation.error as Error | null)?.message} />;
  return <Editor initial={draftFromAutomation(automation.data)} id={id} />;
}

function Editor({ initial, id }: { initial?: Draft; id?: string }) {
  const { user, project, projects, hasRole } = useSession();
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
  const leave = () => void navigate(id ? { to: '/automations/$automationId', params: { automationId: id } } : { to: '/automations' });
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = useMemo(() => validateDraft(draft), [draft]);
  const shown = submitted ? errors : {};
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const variables = variablesFor(draft, options.data);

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
      const message = err instanceof ApiError ? formatApiError(err) : (err as Error).message;
      setServerError(message);
      toast.error(tr('couldNotSave'), { description: message });
    }
  }

  return (
    <div className="flex h-full flex-col">
      <FormHeader
        title={id ? tr('editAutomation') : tr('newAutomation')}
        description={draft.name || tr('triggerActions')}
        onCancel={leave}
        primary={{ label: id ? tr('save') : tr('createAutomation'), form: AUTOMATION_FORM_ID, loading: save.isPending, disabled: !!id && !dirty }}
      />
      <form
        id={AUTOMATION_FORM_ID}
        className="flex-1 overflow-y-auto"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {/* flat sections on the content plane, each form in a faint well (D69); the one primary stays in FormHeader (D63) */}
        <div className="mx-auto w-full max-w-3xl space-y-8 p-4 sm:p-6 sm:pb-12">
          {/* D15: an error is text with a red icon, not a red band */}
          {serverError && <FieldErrorText text={serverError} className="text-sm" />}

          <FormSection title={tr('basics')}>
            <Field label={tr('name')} error={shown['name']}>
              {(p) => <Input {...p} value={draft.name} onChange={(e) => update({ name: e.target.value })} placeholder={tr('eGDailyDigestAt')} data-autofocus />}
            </Field>
            <Field label={tr('description')} help={tr('optionalWhatItDoesAnd')}>
              {(p) => <Textarea {...p} value={draft.description} onChange={(e) => update({ description: e.target.value })} rows={2} />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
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
              <Field label={tr('runsOnBehalfOf')} help={tr('agentsUseThisPersonS')}>
                {(p) => (
                  <Select {...p} value={draft.ownerId} onChange={(e) => update({ ownerId: e.target.value })} disabled={!hasRole('admin')}>
                    {(options.data?.members ?? [{ id: user.id, name: user.name, email: user.email }]).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name || m.email}
                        {m.id === user.id ? ' (Ty)' : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {/* PLQ-574 (D60, b2): automatic starts run on a device of the owner */}
            <RunWhereField value={draft.runWhere ?? null} onChange={(runWhere) => update({ runWhere })} authorId={draft.ownerId} disabled={draft.ownerId !== user.id && !hasRole('admin')} />
            <label className="flex items-center gap-3 border-t border-border-faint pt-4 text-sm">
              <Switch checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={tr('on')} />
              {tr('on')}
            </label>
          </FormSection>

          <TriggerSection draft={draft} update={update} options={options.data} errors={shown} />

          <FormSection title={tr('actions')} description={tr('runInOrderAnError')}>
            {draft.actions.length === 0 && (shown['actions'] ? <FieldErrorText text={shown['actions']} className="text-sm" /> : <p className="text-sm text-muted">{tr('addTheFirstAction')}</p>)}
            <ol className="space-y-3">
              {draft.actions.map((action, i) => (
                <ActionCard
                  key={i}
                  index={i}
                  count={draft.actions.length}
                  action={action}
                  error={shown[`action.${i}`]}
                  options={options.data}
                  draft={draft}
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
            {/* the action kinds as quiet tiles: one click adds that action at the end */}
            <div className="space-y-1.5">
              <p id="automation-add-action" className="flex items-center gap-1.5 text-xs font-medium text-muted">
                <Plus className="size-3.5" aria-hidden /> {tr('addAction')}
              </p>
              <div role="group" aria-labelledby="automation-add-action" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(Object.keys(ACTION_LABEL) as ActionKind[]).map((kind) => {
                  const Icon = ACTION_ICONS[kind];
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={optionTileClass(false)}
                      disabled={draft.actions.length >= 10}
                      aria-label={`${tr('addAction')}: ${ACTION_LABEL[kind]}`}
                      onClick={() => update({ actions: [...draft.actions, emptyAction(kind)] })}
                    >
                      <Icon aria-hidden />
                      <span className="min-w-0 truncate">{ACTION_LABEL[kind]}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-1.5 border-t border-border-faint pt-4">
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
          </FormSection>

          {draft.triggerKind !== 'schedule' && (
            <FormSection title={tr('noDuplicates')} description={tr('aKeyHandledBeforeGives')}>
              <Field label={tr('deduplicationKey')} help={tr('emptyTheKeyTheIntegration')}>
                {(p) => (
                  <Input {...p} value={draft.dedupeKey} onChange={(e) => update({ dedupeKey: e.target.value })} placeholder={tr('eG', { example: '{{issue.id}}' })} className="font-mono text-sm" />
                )}
              </Field>
            </FormSection>
          )}
        </div>
      </form>
      {guard.dialog}
    </div>
  );
}

const AUTOMATION_FORM_ID = 'automation-form';

/** one part of the form: a flat `ListSection` heading over a `SettingsWell` with its fields (D69, like the agent form) */
function FormSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <ListSection title={title} description={description}>
      <SettingsWell>{children}</SettingsWell>
    </ListSection>
  );
}

/** an error as text with a red icon (D15), never a tinted box or a red border */
function FieldErrorText({ text, className }: { text: string; className?: string }) {
  return (
    <p role="alert" className={cn('flex items-start gap-1.5 text-xs text-fg', className)}>
      <XCircle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
    </p>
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

// ---------------------------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------------------------

function TriggerSection({ draft, update, options, errors }: { draft: Draft; update: (p: Partial<Draft>) => void; options: AutomationOptions | undefined; errors: Record<string, string> }) {
  const kinds: TriggerKind[] = ['schedule', 'webhook', 'poll', 'event'];
  return (
    <FormSection title={tr('trigger')} description={tr('whenTheAutomationShouldRun')}>
      {/* the trigger kinds as quiet option tiles; the chosen one has the honey stroke */}
      <OptionTiles
        label={tr('trigger')}
        className="grid-cols-2"
        options={kinds.map((k) => ({ id: k, label: TRIGGER_LABEL[k], icon: <TriggerIcon kind={k} /> }))}
        value={draft.triggerKind}
        onChange={(triggerKind) => update({ triggerKind })}
      />
      {draft.triggerKind === 'schedule' && <ScheduleEditor draft={draft} update={update} error={errors['schedule']} />}
      {draft.triggerKind === 'webhook' && <WebhookEditor draft={draft} update={update} options={options} error={errors['trigger']} />}
      {draft.triggerKind === 'poll' && (
        <div className="space-y-3">
          <WebhookEditor draft={draft} update={update} options={options} error={errors['trigger']} polling />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={tr('pollEveryMinutes')}
              error={errors['poll']}
              help={tr('hive5ChecksTheIntegrationItself', { describeIntervalSeconds: describeIntervalSeconds(Math.round((draft.poll.intervalMinutes || 0) * 60)) })}
            >
              {(p) => <Input {...p} type="number" min={1} max={10080} value={draft.poll.intervalMinutes} onChange={(e) => update({ poll: { intervalMinutes: Number(e.target.value) } })} />}
            </Field>
          </div>
          <p className="text-xs text-muted">{tr('theFirstPollRemembersThe')}</p>
        </div>
      )}
      {draft.triggerKind === 'event' && (
        <Field label={tr('event')} error={errors['trigger']} help={options?.events.find((e) => e.event === draft.event.event)?.description}>
          {(p) => (
            <Select {...p} value={draft.event.event} onChange={(e) => update({ event: { event: e.target.value } })}>
              {(options?.events ?? []).map((e) => (
                <option key={e.event} value={e.event}>
                  {e.label}
                </option>
              ))}
              {options && !options.events.some((e) => e.event === draft.event.event) && <option value={draft.event.event}>{draft.event.event}</option>}
            </Select>
          )}
        </Field>
      )}
      {draft.triggerKind !== 'schedule' && <FilterEditor draft={draft} update={update} error={errors['filter']} variables={variablesFor(draft, options)} />}
    </FormSection>
  );
}

function ScheduleEditor({ draft, update, error }: { draft: Draft; update: (p: Partial<Draft>) => void; error: string | undefined }) {
  const s = draft.schedule;
  const set = (patch: Partial<Draft['schedule']>) => update({ schedule: { ...s, ...patch } });
  const presetInput = useDebounced(draftTrigger(draft), 400);
  const preview = useSchedulePreview(
    presetInput.kind === 'schedule' && presetInput.preset
      ? { preset: presetInput.preset as SchedulePreset, ...(presetInput.preset.type === 'cron' ? { cron: presetInput.cron } : {}), timezone: presetInput.timezone ?? 'Europe/Warsaw' }
      : null,
  );
  const presets: { id: Draft['schedule']['preset']; label: string }[] = [
    { id: 'weekdays', label: tr('weekdays') },
    { id: 'daily', label: tr('daily') },
    { id: 'interval', label: tr('everyXMinutes') },
    { id: 'cron', label: 'Cron' },
  ];
  return (
    <div className="space-y-3">
      <OptionTiles label={tr('scheduleType')} className="grid-cols-2 sm:grid-cols-4" options={presets} value={s.preset} onChange={(preset) => set({ preset })} />
      <div className="grid gap-3 sm:grid-cols-2">
        {(s.preset === 'daily' || s.preset === 'weekdays') && (
          <Field label={tr('time')} error={error}>
            {(p) => <Input {...p} type="time" value={s.time} onChange={(e) => set({ time: e.target.value })} />}
          </Field>
        )}
        {s.preset === 'interval' && (
          <Field label={tr('everyHowManyMinutes')} error={error} help={tr('eG1560Hourly')}>
            {(p) => <Input {...p} type="number" min={1} max={10080} value={s.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} />}
          </Field>
        )}
        {s.preset === 'cron' && (
          <Field label={tr('cronExpression')} error={error ?? preview.data?.error ?? undefined} help={tr('minuteHourDayMonthDay')}>
            {(p) => <Input {...p} value={s.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" className="font-mono" />}
          </Field>
        )}
        <Field label={tr('afterServerDowntime2')} help={CATCH_UP_OPTIONS.find((o) => o.value === s.catchUp)?.help}>
          {(p) => (
            <Select {...p} value={s.catchUp} onChange={(e) => set({ catchUp: e.target.value as Draft['schedule']['catchUp'] })}>
              {CATCH_UP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={tr('timeZone')}>
          {(p) => (
            <Select {...p} value={s.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {['Europe/Warsaw', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'].map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {preview.data && preview.data.nextRuns.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <CalendarClock className="size-3.5" aria-hidden /> {tr('next')}
          {preview.data.nextRuns.map((r) => (
            <span key={r} className="rounded-sm border border-border-faint bg-surface px-1.5 py-0.5 tabular-nums">
              {formatDateParts(r, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function WebhookEditor({
  draft,
  update,
  options,
  error,
  polling,
}: {
  draft: Draft;
  update: (p: Partial<Draft>) => void;
  options: AutomationOptions | undefined;
  error: string | undefined;
  polling?: boolean;
}) {
  const apps = options?.apps ?? [];
  const app = apps.find((a) => a.slug === draft.webhook.source);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={tr('integration')} error={error} help={apps.length === 0 ? tr('noIntegrationsAvailableOnThe') : undefined}>
        {(p) => (
          <Select
            {...p}
            value={draft.webhook.source}
            onChange={(e) => {
              const next = apps.find((a) => a.slug === e.target.value);
              update({ webhook: { source: e.target.value, event: next?.events[0]?.event ?? '' } });
            }}
          >
            {apps.map((a) => (
              <option key={a.slug} value={a.slug}>
                {a.name}
              </option>
            ))}
            {!app && <option value={draft.webhook.source}>{draft.webhook.source}</option>}
          </Select>
        )}
      </Field>
      <Field
        label={tr('event')}
        help={
          polling ? undefined : (
            <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="underline">
              {tr('setUpAWebhookOr')}
            </Link>
          )
        }
      >
        {(p) => (
          <Select {...p} value={draft.webhook.event} onChange={(e) => update({ webhook: { ...draft.webhook, event: e.target.value } })}>
            {(app?.events ?? []).map((e) => (
              <option key={e.event} value={e.event}>
                {e.label}
              </option>
            ))}
            {!app?.events.some((e) => e.event === draft.webhook.event) && <option value={draft.webhook.event}>{draft.webhook.event}</option>}
          </Select>
        )}
      </Field>
    </div>
  );
}

/** Trigger conditions: a list of rows, or raw JSON for filters the list cannot show. */
export function FilterEditor({ draft, update, error, variables }: { draft: Draft; update: (p: Partial<Draft>) => void; error: string | undefined; variables: string[] }) {
  const advanced = draft.filterJson !== null;
  const [jsonError, setJsonError] = useState<string | null>(null);
  const rows = draft.filters;
  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => update({ filters: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="space-y-2 rounded-lg border border-border-faint bg-surface p-3">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-sm font-medium">
          {tr('conditions')} <span className="font-normal text-muted">{tr('allMustBeMet')}</span>
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (advanced) {
              const parsed = parseFilterJson(draft.filterJson ?? '');
              if (!parsed.ok) {
                setJsonError(filterJsonMessage(parsed.error));
                return;
              }
              const back = filterToRows(parsed.filter);
              if (back === null) {
                toast.warning(tr('thisFilterCannotBeShown'));
                return;
              }
              update({ filterJson: null, filters: back });
            } else {
              const t = draftTrigger({ ...draft, filterJson: null });
              update({ filterJson: JSON.stringify('filter' in t ? (t.filter ?? {}) : {}, null, 2) });
            }
          }}
        >
          {advanced ? tr('listOfConditions') : 'JSON'}
        </Button>
      </div>
      {advanced ? (
        <Field label={tr('filterJson')} error={error ?? jsonError ?? undefined} help='Np. { "issue.level": ["error", "fatal"], "message.body": { "$contains": "deploy" } }'>
          {(p) => (
            <Textarea
              {...p}
              value={draft.filterJson ?? ''}
              onChange={(e) => {
                setJsonError(null);
                update({ filterJson: e.target.value });
              }}
              rows={5}
              className="font-mono text-xs"
            />
          )}
        </Field>
      ) : (
        <>
          {rows.length === 0 && <p className="text-xs text-muted">{tr('noConditionsEveryEventRuns')}</p>}
          <datalist id="automation-filter-paths">
            {variables.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[1.2fr_1fr_1.2fr_auto]">
              <Input
                value={r.path}
                onChange={(e) => setRow(i, { path: e.target.value })}
                placeholder={tr('fieldEGIssueLevel')}
                list="automation-filter-paths"
                className="col-span-1 font-mono text-xs"
                aria-label={tr('field')}
              />
              <Select value={r.op} onChange={(e) => setRow(i, { op: e.target.value as FilterOp })} className="order-3 col-span-2 sm:order-none sm:col-span-1" aria-label={tr('condition')}>
                {FILTER_OPS.map((o) => (
                  <option key={o.op} value={o.op}>
                    {o.label}
                  </option>
                ))}
              </Select>
              <Input
                value={r.value}
                onChange={(e) => setRow(i, { value: e.target.value })}
                disabled={r.op === 'exists'}
                placeholder={tr('value')}
                className="order-4 col-span-2 sm:order-none sm:col-span-1"
                aria-label={tr('value2')}
              />
              <Button variant="ghost" size="icon" aria-label={tr('removeCondition')} onClick={() => update({ filters: rows.filter((_, j) => j !== i) })}>
                <X className="size-4" />
              </Button>
            </div>
          ))}
          <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => update({ filters: [...rows, { path: '', op: 'eq', value: '' }] })}>
            {tr('addCondition')}
          </Button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

function ActionCard({
  index,
  count,
  action,
  error,
  options,
  draft,
  onChange,
  onRemove,
  onMove,
}: {
  index: number;
  count: number;
  action: AutomationActionDef;
  error: string | undefined;
  options: AutomationOptions | undefined;
  draft: Draft;
  onChange: (a: AutomationActionDef) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  const Icon = ACTION_ICONS[action.kind];
  return (
    // nested in the well: the surface with a faint stroke; an error is text with a red icon, not a red border (D15)
    <li className="rounded-lg border border-border-faint bg-surface">
      <div className="flex items-center gap-2 border-b border-border-faint px-3 py-2">
        <span className="grid size-6 place-items-center rounded-md bg-fill text-xs font-semibold text-muted tabular-nums">{index + 1}</span>
        <Icon className="size-4 text-muted" aria-hidden />
        <span className="flex-1 text-sm font-medium">{ACTION_LABEL[action.kind]}</span>
        <Button variant="ghost" size="icon-sm" aria-label={tr('moveUp')} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr('moveDown')} disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={tr('removeAction')} onClick={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="space-y-3 p-3">
        <ActionFields action={action} onChange={onChange} options={options} draft={draft} />
        {error && <FieldErrorText text={error} />}
      </div>
    </li>
  );
}

function ActionFields({ action, onChange, options, draft }: { action: AutomationActionDef; onChange: (a: AutomationActionDef) => void; options: AutomationOptions | undefined; draft: Draft }) {
  const { projects } = useSession();
  const agents = options?.agents?.map((a) => ({ id: a.id, label: `${a.name}${a.role ? ` (${a.role})` : ''}` })) ?? (options ? null : []);
  const workflows = options?.workflows?.map((w) => ({ id: w.id, label: w.name })) ?? (options ? null : []);
  const channels = options?.channels?.map((c) => ({ id: c.id, label: `#${c.name}` })) ?? (options ? null : []);

  switch (action.kind) {
    case 'run_agent':
      return (
        <>
          <Field label="Agent">
            {(p) => (
              <EntityPicker
                {...p}
                value={action.agentId}
                onChange={(agentId) => onChange(withAgent(action, agentId))}
                items={agents}
                placeholder={tr('pickAnAgent')}
                emptyLabel={action.agentSlug ? tr('bySlug', { slug: action.agentSlug }) : tr('pickAnAgent')}
              />
            )}
          </Field>
          <Field label={tr('instruction')} help={tr('theAgentAlsoGetsThe')}>
            {(p) => (
              <Textarea
                {...p}
                value={action.instruction}
                onChange={(e) => onChange({ ...action, instruction: e.target.value })}
                rows={4}
                placeholder={tr('eGReviewPrAnd', { example: '{{pr.number}}' })}
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={tr('postTheReplyInA')} help={tr('optional')}>
              {(p) => (
                <EntityPicker {...p} value={action.postToChannelId ?? ''} onChange={(postToChannelId) => onChange({ ...action, postToChannelId })} items={channels} placeholder={tr('doNotPost')} />
              )}
            </Field>
            <label className="flex items-center gap-3 self-end pb-2 text-sm">
              <Switch checked={action.wait !== false} onChange={(wait) => onChange({ ...action, wait })} label={tr('waitForTheResult')} />
              {tr('waitForTheAgentS')}
            </label>
          </div>
        </>
      );
    case 'run_workflow':
      return (
        <>
          <Field label="Workflow" help={action.workflowSlug && !action.workflowId ? tr('bySlug', { slug: action.workflowSlug }) : tr('theTaskCreatedByAn')}>
            {(p) => <EntityPicker {...p} value={action.workflowId} onChange={(workflowId) => onChange({ ...action, workflowId })} items={workflows} placeholder={tr('pickAWorkflow')} />}
          </Field>
          <Field label={tr('taskOptional')} help={tr('byDefaultTheTaskFrom')}>
            {(p) => <Input {...p} value={action.taskId ?? ''} onChange={(e) => onChange({ ...action, taskId: e.target.value })} placeholder="{{task.id}}" className="font-mono text-xs" />}
          </Field>
        </>
      );
    case 'create_task':
      return (
        <>
          <Field label={tr('title')}>
            {(p) => <Input {...p} value={action.title} onChange={(e) => onChange({ ...action, title: e.target.value })} placeholder={tr('eGRootCauseCheck', { example: '{{issue.title}}' })} />}
          </Field>
          <Field label={tr('descriptionMarkdown')}>{(p) => <Textarea {...p} value={action.description ?? ''} onChange={(e) => onChange({ ...action, description: e.target.value })} rows={3} />}</Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={tr('project')}>
              {(p) => (
                <Select {...p} value={action.projectId} onChange={(e) => onChange({ ...action, projectId: e.target.value })}>
                  <option value="">{draft.projectId ? tr('theAutomationSProject') : tr('fromTheTriggerMappedProject')}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                  {action.projectId && !projects.some((pr) => pr.id === action.projectId) && <option value={action.projectId}>{action.projectId}</option>}
                </Select>
              )}
            </Field>
            <Field label={tr('priority')}>
              {(p) => (
                <Select {...p} value={action.priority ?? 'none'} onChange={(e) => onChange({ ...action, priority: e.target.value as NonNullable<typeof action.priority> })}>
                  {Object.entries(PRIORITY_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={tr('labels')} help={tr('commaSeparated')}>
              {(p) => <LabelsInput {...p} value={action.labels ?? []} onChange={(labels) => onChange({ ...action, labels })} />}
            </Field>
          </div>
          <Field label={tr('runAWorkflowForThe')} help={tr('optionalInsteadOfASeparate')}>
            {(p) => (
              <EntityPicker {...p} value={action.startWorkflowId ?? ''} onChange={(startWorkflowId) => onChange({ ...action, startWorkflowId })} items={workflows} placeholder={tr('noWorkflow')} />
            )}
          </Field>
        </>
      );
    case 'post_message':
      return (
        <>
          <Field label={tr('channel')}>
            {(p) => <EntityPicker {...p} value={action.channelId} onChange={(channelId) => onChange({ ...action, channelId })} items={channels} placeholder={tr('pickAChannel')} />}
          </Field>
          <Field label={tr('contentMarkdown')}>
            {(p) => <Textarea {...p} value={action.body} onChange={(e) => onChange({ ...action, body: e.target.value })} rows={3} placeholder={tr('eGNewTask', { example: '{{task.title}}' })} />}
          </Field>
        </>
      );
  }
}

function LabelsInput({ value, onChange, ...rest }: { value: string[]; onChange: (v: string[]) => void; id?: string }) {
  const [text, setText] = useState(value.join(', '));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-sync only when the labels change, not on every new array
  useEffect(() => setText(value.join(', ')), [value.join(',')]);
  return (
    <Input
      {...rest}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() =>
        onChange(
          text
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        )
      }
      placeholder="bug, sentry"
    />
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const key = JSON.stringify(value);
  const [v, setV] = useState(value);
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the serialized value, so an equal new object does not restart the timer
  }, [key, ms]);
  return v;
}

function withAgent(action: Extract<AutomationActionDef, { kind: 'run_agent' }>, agentId: string): AutomationActionDef {
  const { agentSlug, ...rest } = action;
  // choosing a concrete agent replaces a catalog slug reference
  return agentId ? { ...rest, agentId } : { ...rest, agentId, ...(agentSlug ? { agentSlug } : {}) };
}
