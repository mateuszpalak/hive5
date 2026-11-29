import { useState } from 'react';
import { Check, Copy, FileJson, Globe, Lock, Pencil, Play, Plus, RefreshCw, Trash2, Waypoints } from 'lucide-react';
import type { RemoteAgent, RemoteAgentTask } from '@hive/contracts';
import { useSession } from '@/shell';
import { Avatar, Badge, Button, Card, CardHeader, cn, ConfirmDialog, Dialog, EmptyState, Field, Input, Markdown, Select, Spinner, Switch, Textarea, toast } from '@/ui';
import {
  useCancelRemoteTask,
  useCardPreview,
  useCreateRemoteAgent,
  useDeleteRemoteAgent,
  useExposures,
  useRefreshRemoteAgent,
  useRemoteAgents,
  useRemoteTasks,
  useSavingExposures,
  useSetExposure,
  useTestRemoteAgent,
  useUpdateRemoteAgent,
} from './api';
import {
  STATUS_TEXT,
  TASK_STATE_TEXT,
  authBody,
  authLabel,
  curlExample,
  emptyForm,
  formFromAgent,
  statusTone,
  taskTone,
  toCreateBody,
  validateForm,
  type AuthKind,
  type RemoteAgentForm,
} from './logic';
import type { ExposedAgentView } from './types';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function copy(text: string, what: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(`Skopiowano ${what}`))
    .catch(() => toast.error('Nie udało się skopiować'));
}

/** Ustawienia → A2A: publish Hive5 agents over the Agent2Agent protocol and connect remote agents. */
export function A2APanel() {
  return (
    <div className="space-y-6">
      <PublishedAgents />
      <RemoteAgents />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// published Hive5 agents
// ---------------------------------------------------------------------------------------------

function PublishedAgents() {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const exposures = useExposures();
  const setExposure = useSetExposure();
  const saving = useSavingExposures();
  const [cardOf, setCardOf] = useState<ExposedAgentView | null>(null);
  const agents = exposures.data ?? [];

  const toggle = (a: ExposedAgentView, patch: { enabled: boolean } | { cardPublic: boolean }) =>
    setExposure.mutate(
      { agentId: a.agentId, ...patch },
      {
        onSuccess: ({ agent }) => {
          if ('enabled' in patch) toast.success(agent.published ? `Opublikowano „${agent.name}” przez A2A` : `Wycofano „${agent.name}” z A2A`);
        },
        onError: (err) => toast.error(exposureErrorTitle(a.name, patch), { description: (err as Error).message }),
      },
    );

  return (
    <Card>
      <CardHeader
        title="Agenci Hive5 w A2A"
        description={
          <>
            Opublikowani agenci są dostępni dla innych systemów zgodnych z protokołem Agent2Agent. Klient uwierzytelnia się osobistym tokenem API (Ustawienia → Tokeny API), a agent działa w imieniu
            właściciela tokenu — na jego koncie Claude i z jego uprawnieniami.
            {isAdmin && ' „Karta publiczna” pozwala pobrać kartę agenta (nazwę, opis, umiejętności) bez tokenu; wysłanie wiadomości zawsze wymaga tokenu.'}
          </>
        }
      />
      {exposures.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : agents.length === 0 ? (
        <EmptyState icon={<Waypoints className="size-6" />} title="Brak agentów" description="Utwórz agenta lub zainstaluj go z Marketplace, aby móc go opublikować." />
      ) : (
        <ul className="divide-y divide-border">
          {agents.map((a) => (
            <li key={a.agentId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <Avatar name={a.name} src={a.avatar} kind="agent" size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {a.name}
                    {a.published ? <Badge tone="success">Opublikowany</Badge> : <Badge>Prywatny</Badge>}
                    {a.published && !a.cardPublic && (
                      <Badge>
                        <Lock className="mr-1 inline size-3" />
                        Karta za tokenem
                      </Badge>
                    )}
                  </p>
                  {a.role && <p className="truncate text-xs text-muted">{a.role}</p>}
                  <p className="mt-1 truncate text-xs text-subtle">Umiejętności: {a.skills.map((s) => s.name).join(', ') || '—'}</p>
                  {a.published && (
                    <div className="mt-2 flex items-center gap-1">
                      <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs" title={a.cardUrl}>
                        {a.cardUrl}
                      </code>
                      <Button size="icon-sm" variant="ghost" aria-label="Kopiuj adres karty" onClick={() => copy(a.cardUrl, 'adres karty agenta')}>
                        <Copy className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                <Button size="sm" variant="ghost" icon={<FileJson className="size-4" />} onClick={() => setCardOf(a)}>
                  Karta
                </Button>
                {a.published && isAdmin && <LabeledSwitch label="Karta publiczna" checked={a.cardPublic} disabled={saving.has(a.agentId)} onChange={(v) => toggle(a, { cardPublic: v })} />}
                <LabeledSwitch label="Publikuj" checked={a.published} disabled={!isAdmin || saving.has(a.agentId)} onChange={(v) => toggle(a, { enabled: v })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {!isAdmin && agents.length > 0 && <p className="border-t border-border px-4 py-2 text-xs text-muted">Publikować agentów mogą administratorzy organizacji.</p>}
      {cardOf && <CardDialog agent={cardOf} onClose={() => setCardOf(null)} />}
    </Card>
  );
}

function exposureErrorTitle(name: string, patch: { enabled: boolean } | { cardPublic: boolean }): string {
  if ('enabled' in patch) return patch.enabled ? `Nie udało się opublikować „${name}”` : `Nie udało się wycofać „${name}” z A2A`;
  return `Nie udało się zmienić dostępu do karty „${name}”`;
}

/** Switch with its name visible next to it (a row can hold two, so an unlabeled one is ambiguous). */
function LabeledSwitch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={cn('flex items-center gap-2 text-xs text-muted', disabled ? 'cursor-default' : 'cursor-pointer')}>
      {label}
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </label>
  );
}

function CardDialog({ agent, onClose }: { agent: ExposedAgentView; onClose: () => void }) {
  const card = useCardPreview(agent.agentId);
  const json = card.data ? JSON.stringify(card.data, null, 2) : '';
  const curl = curlExample(agent.endpointUrl);
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Karta A2A — ${agent.name}`}
      description={agent.published ? 'Tak widzą agenta klienci A2A (wersja protokołu 1.0; bez nagłówka A2A-Version serwowana jest karta 0.3).' : 'Podgląd — agent nie jest jeszcze opublikowany.'}
      footer={
        <Button variant="primary" onClick={onClose}>
          Zamknij
        </Button>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="space-y-2">
          <UrlRow label="Karta agenta" value={agent.cardUrl} />
          <UrlRow label="Endpoint JSON-RPC" value={agent.endpointUrl} />
        </div>
        {card.isLoading ? <Spinner /> : <pre className="max-h-72 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed">{json}</pre>}
        <div>
          <p className="mb-1 flex items-center justify-between text-xs font-medium text-muted">
            Przykład wywołania
            <Button size="icon-sm" variant="ghost" aria-label="Kopiuj przykład" onClick={() => copy(curl, 'przykład')}>
              <Copy className="size-4" />
            </Button>
          </p>
          <pre className="overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed">{curl}</pre>
        </div>
      </div>
    </Dialog>
  );
}

function UrlRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
      <span className="w-36 shrink-0 text-xs text-muted">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs" title={value}>
          {value}
        </code>
        <Button size="icon-sm" variant="ghost" aria-label={`Kopiuj: ${label}`} onClick={() => copy(value, label.toLowerCase())}>
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// remote agents
// ---------------------------------------------------------------------------------------------

function RemoteAgents() {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const remote = useRemoteAgents();
  const update = useUpdateRemoteAgent();
  const refresh = useRefreshRemoteAgent();
  const remove = useDeleteRemoteAgent();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<RemoteAgent | null>(null);
  const [testing, setTesting] = useState<RemoteAgent | null>(null);
  const [deleting, setDeleting] = useState<RemoteAgent | null>(null);
  const agents = remote.data ?? [];

  return (
    <Card>
      <CardHeader
        title="Zdalni agenci"
        description={
          <>
            Zewnętrzni agenci A2A, z którymi rozmawia Hive5. Wspomnij <code className="font-mono text-xs">@slug</code> w czacie, aby wysłać im wiadomość — odpowiedź pojawi się w wątku, a kolejne
            wiadomości w tym wątku kontynuują rozmowę.
          </>
        }
        actions={
          isAdmin && (
            <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              Dodaj agenta
            </Button>
          )
        }
      />
      {remote.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : agents.length === 0 ? (
        <EmptyState
          icon={<Globe className="size-6" />}
          title="Brak zdalnych agentów"
          description={isAdmin ? 'Dodaj agenta, podając adres jego karty (…/.well-known/agent-card.json) lub bazowy adres URL.' : 'Administrator organizacji może dodać zdalnych agentów.'}
        />
      ) : (
        <ul className="divide-y divide-border">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <Avatar name={a.name} src={a.card?.iconUrl ?? null} kind="agent" size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {a.name}
                    <code className="font-mono text-xs text-muted">@{a.slug}</code>
                    <Badge tone={statusTone(a.status, a.enabled)}>{a.enabled ? STATUS_TEXT[a.status] : 'Wyłączony'}</Badge>
                  </p>
                  {a.card?.description && <p className="line-clamp-2 text-xs text-muted">{a.card.description}</p>}
                  <p className="mt-1 truncate text-xs text-subtle">
                    {[
                      a.card?.provider?.organization,
                      a.card ? `v${a.card.version}` : null,
                      a.card?.protocolVersion ? `A2A ${a.card.protocolVersion}` : null,
                      a.card?.capabilities.streaming ? 'strumieniowanie' : null,
                      authLabel(a.auth),
                      `sprawdzono: ${when(a.lastCheckedAt)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {a.statusMessage && a.status !== 'ok' && <p className="mt-1 text-xs text-danger">{a.statusMessage}</p>}
                  {a.card && a.card.skills.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {a.card.skills.slice(0, 6).map((s) => (
                        <Badge key={s.id} title={s.description}>
                          {s.name}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1 sm:justify-end">
                <Button size="sm" variant="outline" icon={<Play className="size-4" />} onClick={() => setTesting(a)} disabled={!a.enabled}>
                  Testuj
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Odśwież kartę"
                  loading={refresh.isPending && refresh.variables === a.id}
                  onClick={() =>
                    refresh.mutate(a.id, {
                      onSuccess: ({ remoteAgent }) =>
                        remoteAgent.status === 'ok'
                          ? toast.success('Karta agenta jest aktualna')
                          : toast.warning(STATUS_TEXT[remoteAgent.status], { description: remoteAgent.statusMessage ?? undefined }),
                      onError: (err) => toast.error('Nie udało się odświeżyć', { description: (err as Error).message }),
                    })
                  }
                >
                  <RefreshCw className="size-4" />
                </Button>
                {isAdmin && (
                  <>
                    <Button size="icon-sm" variant="ghost" aria-label="Edytuj" onClick={() => setEditing(a)}>
                      <Pencil className="size-4" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label="Usuń" onClick={() => setDeleting(a)}>
                      <Trash2 className="size-4" />
                    </Button>
                    <Switch
                      checked={a.enabled}
                      label="Włączony"
                      disabled={update.isPending}
                      onChange={(enabled) => update.mutate({ id: a.id, enabled }, { onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }) })}
                    />
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {adding && <RemoteAgentDialog onClose={() => setAdding(false)} />}
      {editing && <RemoteAgentDialog agent={editing} onClose={() => setEditing(null)} />}
      {testing && <TestDialog agent={testing} onClose={() => setTesting(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        danger
        loading={remove.isPending}
        title={`Usunąć zdalnego agenta „${deleting?.name ?? ''}”?`}
        description="Zapisane dane uwierzytelniające i historia rozmów z tym agentem zostaną usunięte. Wzmianki @slug przestaną działać."
        confirmLabel="Usuń"
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => {
              toast.success('Usunięto zdalnego agenta');
              setDeleting(null);
            },
            onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
          })
        }
      />
    </Card>
  );
}

function RemoteAgentDialog({ agent, onClose }: { agent?: RemoteAgent; onClose: () => void }) {
  const mode = agent ? 'edit' : 'create';
  const create = useCreateRemoteAgent();
  const update = useUpdateRemoteAgent();
  const [form, setForm] = useState<RemoteAgentForm>(agent ? formFromAgent(agent) : emptyForm);
  const [touched, setTouched] = useState(false);
  const errors = validateForm(form, mode);
  const valid = Object.keys(errors).length === 0;
  const set = <K extends keyof RemoteAgentForm>(k: K, v: RemoteAgentForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const pending = create.isPending || update.isPending;
  const err = (k: keyof RemoteAgentForm) => (touched ? errors[k] : undefined);
  const secretSet = agent && agent.auth.kind !== 'none' && agent.auth.configured && agent.auth.kind === form.authKind;

  const submit = () => {
    setTouched(true);
    if (!valid) return;
    if (agent) {
      const authChanged =
        form.authKind !== agent.auth.kind || form.token.trim() || form.key.trim() || (form.authKind === 'api_key' && agent.auth.kind === 'api_key' && form.headerName.trim() !== agent.auth.headerName);
      update.mutate(
        { id: agent.id, ...(form.name.trim() && form.name.trim() !== agent.name ? { name: form.name.trim() } : {}), ...(authChanged ? { auth: authBody(form) } : {}) },
        {
          onSuccess: ({ remoteAgent }) => {
            if (remoteAgent.status === 'ok') toast.success('Zapisano');
            else toast.warning(`Zapisano, ale: ${STATUS_TEXT[remoteAgent.status]}`, { description: remoteAgent.statusMessage ?? undefined });
            onClose();
          },
          onError: (e) => toast.error('Nie udało się zapisać', { description: (e as Error).message }),
        },
      );
      return;
    }
    create.mutate(toCreateBody(form), {
      onSuccess: ({ remoteAgent }) => {
        toast.success(`Dodano „${remoteAgent.name}” — wspomnij @${remoteAgent.slug} w czacie`);
        onClose();
      },
      onError: (e) => toast.error('Nie udało się dodać agenta', { description: (e as Error).message }),
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={agent ? `Edytuj „${agent.name}”` : 'Dodaj zdalnego agenta'}
      description={agent ? undefined : 'Hive5 pobierze kartę agenta (Agent Card) i sprawdzi połączenie. Obsługiwane są wersje protokołu 1.0 i 0.3.'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" loading={pending} icon={<Check className="size-4" />} onClick={submit} disabled={touched && !valid}>
            {agent ? 'Zapisz' : 'Dodaj'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!agent && (
          <Field label="Adres karty agenta" help="np. https://agent.example.com/.well-known/agent-card.json albo https://agent.example.com" error={err('cardUrl')}>
            {(p) => <Input {...p} value={form.cardUrl} onChange={(e) => set('cardUrl', e.target.value)} placeholder="https://…" inputMode="url" data-autofocus />}
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nazwa" help={agent ? undefined : 'Domyślnie z karty agenta'}>
            {(p) => <Input {...p} value={form.name} onChange={(e) => set('name', e.target.value)} />}
          </Field>
          <Field label="Slug (@wzmianka)" help={agent ? 'Nie można zmienić' : 'Domyślnie z nazwy'} error={err('slug')}>
            {(p) => <Input {...p} value={form.slug} disabled={Boolean(agent)} onChange={(e) => set('slug', e.target.value.toLowerCase())} placeholder="np. pogoda" />}
          </Field>
        </div>
        <Field label="Uwierzytelnienie">
          {(p) => (
            <Select {...p} value={form.authKind} onChange={(e) => set('authKind', e.target.value as AuthKind)}>
              <option value="none">Brak</option>
              <option value="bearer">Token Bearer (Authorization)</option>
              <option value="api_key">Klucz API w nagłówku</option>
            </Select>
          )}
        </Field>
        {form.authKind === 'bearer' && (
          <Field label="Token" help={secretSet ? 'Zapisany — zostaw puste, aby go nie zmieniać' : 'Przechowywany w postaci zaszyfrowanej'} error={err('token')}>
            {(p) => <Input {...p} type="password" autoComplete="off" value={form.token} onChange={(e) => set('token', e.target.value)} placeholder={secretSet ? '••••••••' : ''} />}
          </Field>
        )}
        {form.authKind === 'api_key' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nagłówek" error={err('headerName')}>
              {(p) => <Input {...p} value={form.headerName} onChange={(e) => set('headerName', e.target.value)} />}
            </Field>
            <Field label="Klucz" help={secretSet ? 'Zapisany — zostaw puste' : undefined} error={err('key')}>
              {(p) => <Input {...p} type="password" autoComplete="off" value={form.key} onChange={(e) => set('key', e.target.value)} placeholder={secretSet ? '••••••••' : ''} />}
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function TestDialog({ agent, onClose }: { agent: RemoteAgent; onClose: () => void }) {
  const test = useTestRemoteAgent();
  const tasks = useRemoteTasks(agent.id);
  const cancel = useCancelRemoteTask();
  const [text, setText] = useState('Cześć! To test połączenia z Hive5. Przedstaw się w jednym zdaniu.');
  const result = test.data;

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Test — ${agent.name}`}
      description="Wiadomość zostanie wysłana w Twoim imieniu. Przed wysłaniem Hive5 odświeża kartę agenta."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Zamknij
          </Button>
          <Button
            variant="primary"
            icon={<Play className="size-4" />}
            loading={test.isPending}
            disabled={!text.trim()}
            onClick={() => test.mutate({ id: agent.id, text: text.trim() }, { onError: (e) => toast.error('Test nie powiódł się', { description: (e as Error).message }) })}
          >
            Wyślij
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Wiadomość">{(p) => <Textarea {...p} value={text} onChange={(e) => setText(e.target.value)} rows={3} />}</Field>
        {result && (
          <div className="space-y-2 rounded-lg border border-border p-3">
            {result.remoteAgent.status !== 'ok' ? (
              <p className="text-sm text-danger">
                {STATUS_TEXT[result.remoteAgent.status]}: {result.remoteAgent.statusMessage}
              </p>
            ) : result.task ? (
              <TaskResult task={result.task} />
            ) : null}
          </div>
        )}
        <div>
          <p className="mb-2 text-xs font-medium text-muted">Ostatnie rozmowy</p>
          {tasks.isLoading ? (
            <Spinner />
          ) : (tasks.data ?? []).length === 0 ? (
            <p className="text-xs text-subtle">Brak.</p>
          ) : (
            <ul className="max-h-60 divide-y divide-border overflow-auto rounded-lg border border-border">
              {(tasks.data ?? []).slice(0, 10).map((t) => (
                <li key={t.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                  <Badge tone={taskTone(t.state)}>{TASK_STATE_TEXT[t.state]}</Badge>
                  <span className="min-w-0 flex-1 truncate" title={t.input}>
                    {t.input}
                  </span>
                  <span className="shrink-0 text-subtle">{when(t.createdAt)}</span>
                  {(t.state === 'working' || t.state === 'submitted' || t.state === 'input-required') && (
                    <Button size="sm" variant="ghost" loading={cancel.isPending && cancel.variables === t.id} onClick={() => cancel.mutate(t.id)}>
                      Anuluj
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function TaskResult({ task }: { task: RemoteAgentTask }) {
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <Badge tone={taskTone(task.state)}>{TASK_STATE_TEXT[task.state]}</Badge>
        {task.taskId && <span className="truncate font-mono">zadanie {task.taskId}</span>}
      </p>
      {task.output && (
        <div className="max-h-64 overflow-auto text-sm">
          <Markdown>{task.output}</Markdown>
        </div>
      )}
      {task.error && <p className="text-sm text-danger">{task.error}</p>}
      {task.artifacts
        .filter((a) => a.url)
        .map((a) => (
          <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="block text-xs text-accent underline">
            {a.name}
          </a>
        ))}
    </div>
  );
}
