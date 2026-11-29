import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowDown, ArrowLeft, ArrowUp, Bot, Braces, CalendarClock, ListChecks, MessageSquare, Plus, Trash2, Workflow, X } from 'lucide-react';
import { ApiError, RunnerSelect, useSession } from '@/shell';
import { Button, EmptyState, Field, Input, Menu, PageHeader, Select, Spinner, Switch, Tabs, Textarea, cn, toast } from '@/ui';
import { useAutomation, useOptions, useSaveAutomation, useSchedulePreview } from './api';
import { EntityPicker, Section, TriggerIcon, VariableChips } from './components';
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
  filterToRows,
  validateDraft,
  variablesFor,
  type Draft,
  type FilterOp,
  type TemplateId,
} from './logic';
import type { ActionKind, AutomationActionDef, AutomationOptions, SchedulePreset, TriggerKind } from './types';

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
  if (!automation.data) return <EmptyState className="h-full" title="Nie znaleziono automatyzacji" description={(automation.error as Error | null)?.message} />;
  return <Editor initial={draftFromAutomation(automation.data)} id={id} />;
}

function Editor({ initial, id }: { initial?: Draft; id?: string }) {
  const { user, project, projects, hasRole } = useSession();
  const navigate = useNavigate();
  const options = useOptions();
  const save = useSaveAutomation();
  const [draft, setDraft] = useState<Draft>(() => {
    if (initial) return initial;
    const base = { ...emptyDraft(user.id), projectId: project?.id ?? '' };
    const template = new URLSearchParams(window.location.search).get('template') as TemplateId | null;
    return template && template in TEMPLATES ? TEMPLATES[template].apply(base) : base;
  });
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
      toast.error('Popraw zaznaczone pola');
      return;
    }
    try {
      const saved = await save.mutateAsync({ id, input: draftToInput(draft) });
      toast.success(id ? 'Zapisano zmiany' : 'Utworzono automatyzację');
      void navigate({ to: '/automations/$automationId', params: { automationId: saved.id } });
    } catch (err) {
      const message = err instanceof ApiError ? formatApiError(err) : (err as Error).message;
      setServerError(message);
      toast.error('Nie udało się zapisać', { description: message });
    }
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={
          <Link to={id ? '/automations/$automationId' : '/automations'} params={id ? { automationId: id } : (undefined as never)} aria-label="Wróć">
            <ArrowLeft />
          </Link>
        }
        title={id ? 'Edycja automatyzacji' : 'Nowa automatyzacja'}
        description={draft.name || 'Wyzwalacz → akcje'}
        actions={
          <Button variant="primary" size="sm" loading={save.isPending} onClick={() => void submit()}>
            {id ? 'Zapisz' : 'Utwórz'}
          </Button>
        }
      />
      <form
        className="flex-1 overflow-y-auto"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          {serverError && (
            <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger" role="alert">
              {serverError}
            </p>
          )}

          <Section title="Podstawowe">
            <Field label="Nazwa" error={shown['name']}>
              {(p) => <Input {...p} value={draft.name} onChange={(e) => update({ name: e.target.value })} placeholder="np. Codzienny digest o 9:00" data-autofocus />}
            </Field>
            <Field label="Opis" help="Opcjonalnie — co robi i po co.">
              {(p) => <Textarea {...p} value={draft.description} onChange={(e) => update({ description: e.target.value })} rows={2} />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Projekt" help="Zawęża zdarzenia do projektu i jest domyślnym projektem zadań.">
                {(p) => (
                  <Select {...p} value={draft.projectId} onChange={(e) => update({ projectId: e.target.value })}>
                    <option value="">Cała organizacja</option>
                    {projects.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Działa w imieniu" help="Agenci używają konta Claude i uprawnień tej osoby.">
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
            <label className="flex items-center gap-3 text-sm">
              <Switch checked={draft.enabled} onChange={(enabled) => update({ enabled })} label="Włączona" />
              Włączona
            </label>
          </Section>

          <TriggerSection draft={draft} update={update} options={options.data} errors={shown} />

          <Section title="Akcje" description="Wykonywane po kolei. Błąd przerywa przebieg; odpowiedź agenta „brak zmian” kończy go bez powiadomień.">
            {draft.actions.length === 0 && <p className={cn('text-sm', shown['actions'] ? 'text-danger' : 'text-muted')}>{shown['actions'] ?? 'Dodaj pierwszą akcję.'}</p>}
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
            <Menu
              trigger={(p) => (
                <Button {...p} variant="outline" icon={<Plus className="size-4" />} disabled={draft.actions.length >= 10}>
                  Dodaj akcję
                </Button>
              )}
              items={(Object.keys(ACTION_LABEL) as ActionKind[]).map((kind) => {
                const Icon = ACTION_ICONS[kind];
                return { label: ACTION_LABEL[kind], icon: <Icon className="size-4" />, onSelect: () => update({ actions: [...draft.actions, emptyAction(kind)] }) };
              })}
            />
            <div className="space-y-1.5 border-t border-border pt-3">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
                <Braces className="size-3.5" aria-hidden /> Zmienne do użycia w polach akcji (kliknij, aby skopiować)
              </p>
              <VariableChips variables={variables} />
              <p className="text-xs text-subtle">
                Wynik wcześniejszej akcji: <code className="font-mono">{'{{actions.0.result}}'}</code>, utworzone zadanie: <code className="font-mono">{'{{task.id}}'}</code>. Wartość domyślna:{' '}
                <code className="font-mono">{'{{issue.title | brak}}'}</code>.
              </p>
            </div>
          </Section>

          {draft.triggerKind !== 'schedule' && (
            <Section title="Bez duplikatów" description="Ten sam klucz obsłużony wcześniej daje przebieg „brak zmian” — np. ten sam błąd Sentry nie utworzy drugiego zadania.">
              <Field label="Klucz deduplikacji" help="Puste = klucz podany przez integrację (np. identyfikator dostarczenia webhooka).">
                {(p) => <Input {...p} value={draft.dedupeKey} onChange={(e) => update({ dedupeKey: e.target.value })} placeholder="np. {{issue.id}}" className="font-mono text-sm" />}
              </Field>
            </Section>
          )}

          <div className="flex justify-end gap-2 pb-8">
            <Button variant="ghost" onClick={() => void navigate(id ? { to: '/automations/$automationId', params: { automationId: id } } : { to: '/automations' })}>
              Anuluj
            </Button>
            <Button type="submit" variant="primary" loading={save.isPending}>
              {id ? 'Zapisz zmiany' : 'Utwórz automatyzację'}
            </Button>
          </div>
        </div>
      </form>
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

// ---------------------------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------------------------

function TriggerSection({ draft, update, options, errors }: { draft: Draft; update: (p: Partial<Draft>) => void; options: AutomationOptions | undefined; errors: Record<string, string> }) {
  const kinds: TriggerKind[] = ['schedule', 'webhook', 'poll', 'event'];
  return (
    <Section title="Wyzwalacz" description="Kiedy automatyzacja ma się uruchomić.">
      <Tabs
        variant="pill"
        items={kinds.map((k) => ({ id: k, label: TRIGGER_LABEL[k], icon: <TriggerIcon kind={k} /> }))}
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
              label="Odpytuj co (minuty)"
              error={errors['poll']}
              help={`Hive5 sam sprawdza integrację ${describeIntervalSeconds(Math.round((draft.poll.intervalMinutes || 0) * 60))} — publiczny adres webhooka nie jest potrzebny.`}
            >
              {(p) => <Input {...p} type="number" min={1} max={10080} value={draft.poll.intervalMinutes} onChange={(e) => update({ poll: { intervalMinutes: Number(e.target.value) } })} />}
            </Field>
          </div>
          <p className="text-xs text-muted">
            Pierwsze odpytanie zapamiętuje stan (istniejące elementy nie uruchamiają automatyzacji). Zdarzenia, które dotrą też webhookiem, są uruchamiane tylko raz.
          </p>
        </div>
      )}
      {draft.triggerKind === 'event' && (
        <Field label="Zdarzenie" error={errors['trigger']} help={options?.events.find((e) => e.event === draft.event.event)?.description}>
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
    </Section>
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
    { id: 'weekdays', label: 'Dni robocze' },
    { id: 'daily', label: 'Codziennie' },
    { id: 'interval', label: 'Co X minut' },
    { id: 'cron', label: 'Cron' },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Rodzaj harmonogramu">
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={s.preset === p.id}
            onClick={() => set({ preset: p.id })}
            className={cn('rounded-lg border px-3 py-1.5 text-sm transition-colors', s.preset === p.id ? 'border-accent bg-accent-soft font-medium' : 'border-border hover:bg-surface-2')}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {(s.preset === 'daily' || s.preset === 'weekdays') && (
          <Field label="Godzina" error={error}>
            {(p) => <Input {...p} type="time" value={s.time} onChange={(e) => set({ time: e.target.value })} />}
          </Field>
        )}
        {s.preset === 'interval' && (
          <Field label="Co ile minut" error={error} help="np. 15, 60 (co godzinę), 1440 (raz na dobę)">
            {(p) => <Input {...p} type="number" min={1} max={10080} value={s.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} />}
          </Field>
        )}
        {s.preset === 'cron' && (
          <Field label="Wyrażenie cron" error={error ?? preview.data?.error ?? undefined} help="minuta godzina dzień miesiąc dzień-tygodnia, np. 30 8 * * 1">
            {(p) => <Input {...p} value={s.cron} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1-5" className="font-mono" />}
          </Field>
        )}
        <Field label="Po przestoju serwera" help={CATCH_UP_OPTIONS.find((o) => o.value === s.catchUp)?.help}>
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
        <Field label="Strefa czasowa">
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
          <CalendarClock className="size-3.5" aria-hidden /> Najbliższe:
          {preview.data.nextRuns.map((r) => (
            <span key={r} className="rounded bg-surface-2 px-1.5 py-0.5">
              {new Date(r).toLocaleString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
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
      <Field label="Integracja" error={error} help={apps.length === 0 ? 'Brak dostępnych integracji na serwerze.' : undefined}>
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
        label="Zdarzenie"
        help={
          polling ? undefined : (
            <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="underline">
              Skonfiguruj webhook lub odpytywanie w Ustawienia → Integracje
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

function FilterEditor({ draft, update, error, variables }: { draft: Draft; update: (p: Partial<Draft>) => void; error: string | undefined; variables: string[] }) {
  const advanced = draft.filterJson !== null;
  const rows = draft.filters;
  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => update({ filters: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface-2/40 p-3">
      <div className="flex items-center gap-2">
        <p className="flex-1 text-sm font-medium">
          Warunki <span className="font-normal text-muted">(wszystkie muszą być spełnione)</span>
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (advanced) {
              try {
                const parsed = draft.filterJson?.trim() ? (JSON.parse(draft.filterJson) as Record<string, never>) : undefined;
                const back = filterToRows(parsed);
                if (back === null) {
                  toast.warning('Tego filtra nie da się pokazać jako listy warunków');
                  return;
                }
                update({ filterJson: null, filters: back });
              } catch {
                toast.error('Niepoprawny JSON filtra');
              }
            } else {
              const t = draftTrigger({ ...draft, filterJson: null });
              update({ filterJson: JSON.stringify('filter' in t ? (t.filter ?? {}) : {}, null, 2) });
            }
          }}
        >
          {advanced ? 'Lista warunków' : 'JSON'}
        </Button>
      </div>
      {advanced ? (
        <Field label="Filtr (JSON)" error={error} help='Np. { "issue.level": ["error", "fatal"], "message.body": { "$contains": "deploy" } }'>
          {(p) => <Textarea {...p} value={draft.filterJson ?? ''} onChange={(e) => update({ filterJson: e.target.value })} rows={5} className="font-mono text-xs" />}
        </Field>
      ) : (
        <>
          {rows.length === 0 && <p className="text-xs text-muted">Brak warunków — każde zdarzenie uruchomi automatyzację.</p>}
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
                placeholder="pole, np. issue.level"
                list="automation-filter-paths"
                className="col-span-1 font-mono text-xs"
                aria-label="Pole"
              />
              <Select value={r.op} onChange={(e) => setRow(i, { op: e.target.value as FilterOp })} className="order-3 col-span-2 sm:order-none sm:col-span-1" aria-label="Warunek">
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
                placeholder="wartość"
                className="order-4 col-span-2 sm:order-none sm:col-span-1"
                aria-label="Wartość"
              />
              <Button variant="ghost" size="icon" aria-label="Usuń warunek" onClick={() => update({ filters: rows.filter((_, j) => j !== i) })}>
                <X className="size-4" />
              </Button>
            </div>
          ))}
          <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => update({ filters: [...rows, { path: '', op: 'eq', value: '' }] })}>
            Dodaj warunek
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
    <li className={cn('rounded-lg border bg-surface', error ? 'border-danger' : 'border-border')}>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="grid size-6 place-items-center rounded-md bg-surface-2 text-xs font-semibold text-muted">{index + 1}</span>
        <Icon className="size-4 text-muted" aria-hidden />
        <span className="flex-1 text-sm font-medium">{ACTION_LABEL[action.kind]}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Przesuń w górę" disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Przesuń w dół" disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown className="size-4" />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Usuń akcję" onClick={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="space-y-3 p-3">
        <ActionFields action={action} onChange={onChange} options={options} draft={draft} />
        {error && (
          <p className="text-xs text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

function ActionFields({ action, onChange, options, draft }: { action: AutomationActionDef; onChange: (a: AutomationActionDef) => void; options: AutomationOptions | undefined; draft: Draft }) {
  const { projects } = useSession();
  const agents = options?.agents?.map((a) => ({ id: a.id, label: `${a.name}${a.role ? ` — ${a.role}` : ''}` })) ?? (options ? null : []);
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
                placeholder="Wybierz agenta"
                emptyLabel={action.agentSlug ? `Wg sluga: ${action.agentSlug}` : 'Wybierz agenta'}
              />
            )}
          </Field>
          <Field label="Instrukcja" help="Agent dostaje też dane wyzwalacza. Jeśli nie ma nic nowego, odpowie [[brak-zmian]] i nic nie zostanie opublikowane.">
            {(p) => (
              <Textarea
                {...p}
                value={action.instruction}
                onChange={(e) => onChange({ ...action, instruction: e.target.value })}
                rows={4}
                placeholder="np. Zrób review PR #{{pr.number}} i opublikuj komentarz."
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Opublikuj odpowiedź na kanale" help="Opcjonalnie.">
              {(p) => <EntityPicker {...p} value={action.postToChannelId ?? ''} onChange={(postToChannelId) => onChange({ ...action, postToChannelId })} items={channels} placeholder="Nie publikuj" />}
            </Field>
            <label className="flex items-center gap-3 self-end pb-2 text-sm">
              <Switch checked={action.wait !== false} onChange={(wait) => onChange({ ...action, wait })} label="Czekaj na wynik" />
              Czekaj na wynik agenta
            </label>
          </div>
          <Field label="Gdzie działa agent" help="„Moje urządzenie” = urządzenie właściciela automatyzacji.">
            {(p) => (
              <RunnerSelect
                {...p}
                value={action.runner ?? null}
                defaultLabel="Domyślnie (ustawienie agenta)"
                onChange={(runner) => {
                  const { runner: _r, ...rest } = action;
                  onChange(runner ? { ...rest, runner } : rest);
                }}
              />
            )}
          </Field>
        </>
      );
    case 'run_workflow':
      return (
        <>
          <Field label="Workflow" help={action.workflowSlug && !action.workflowId ? `Wg sluga: ${action.workflowSlug}` : 'Zadanie utworzone wcześniejszą akcją zostanie przekazane do workflow.'}>
            {(p) => <EntityPicker {...p} value={action.workflowId} onChange={(workflowId) => onChange({ ...action, workflowId })} items={workflows} placeholder="Wybierz workflow" />}
          </Field>
          <Field label="Zadanie (opcjonalnie)" help="Domyślnie zadanie z wcześniejszej akcji „Utwórz zadanie”.">
            {(p) => <Input {...p} value={action.taskId ?? ''} onChange={(e) => onChange({ ...action, taskId: e.target.value })} placeholder="{{task.id}}" className="font-mono text-xs" />}
          </Field>
        </>
      );
    case 'create_task':
      return (
        <>
          <Field label="Tytuł">
            {(p) => <Input {...p} value={action.title} onChange={(e) => onChange({ ...action, title: e.target.value })} placeholder="np. Weryfikacja przyczyny i poprawka: {{issue.title}}" />}
          </Field>
          <Field label="Opis (markdown)">{(p) => <Textarea {...p} value={action.description ?? ''} onChange={(e) => onChange({ ...action, description: e.target.value })} rows={3} />}</Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Projekt">
              {(p) => (
                <Select {...p} value={action.projectId} onChange={(e) => onChange({ ...action, projectId: e.target.value })}>
                  <option value="">{draft.projectId ? 'Projekt automatyzacji' : 'Z wyzwalacza (zmapowany projekt)'}</option>
                  {projects.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                  {action.projectId && !projects.some((pr) => pr.id === action.projectId) && <option value={action.projectId}>{action.projectId}</option>}
                </Select>
              )}
            </Field>
            <Field label="Priorytet">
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
            <Field label="Etykiety" help="Po przecinku">
              {(p) => <LabelsInput {...p} value={action.labels ?? []} onChange={(labels) => onChange({ ...action, labels })} />}
            </Field>
          </div>
          <Field label="Uruchom workflow dla zadania" help="Opcjonalnie — zamiast osobnej akcji „Uruchom workflow”.">
            {(p) => <EntityPicker {...p} value={action.startWorkflowId ?? ''} onChange={(startWorkflowId) => onChange({ ...action, startWorkflowId })} items={workflows} placeholder="Bez workflow" />}
          </Field>
        </>
      );
    case 'post_message':
      return (
        <>
          <Field label="Kanał">
            {(p) => <EntityPicker {...p} value={action.channelId} onChange={(channelId) => onChange({ ...action, channelId })} items={channels} placeholder="Wybierz kanał" />}
          </Field>
          <Field label="Treść (markdown)">
            {(p) => <Textarea {...p} value={action.body} onChange={(e) => onChange({ ...action, body: e.target.value })} rows={3} placeholder="np. Nowe zadanie: {{task.title}}" />}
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
