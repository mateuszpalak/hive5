import { useState } from 'react';
import { Check, Copy, FileJson, Globe, Lock, Pencil, Play, Plus, RefreshCw, Trash2, Waypoints } from 'lucide-react';
import type { RemoteAgent, RemoteAgentTask } from '@hive/contracts';
import { formatDateParts, useSession } from '@/shell';
import { Avatar, Badge, Button, cn, ConfirmDialog, Dialog, Field, Input, ListEmpty, Markdown, Select, Spinner, Switch, Textarea, toast } from '@/ui';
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
import { a2aMessages } from './messages';

const { t } = a2aMessages;

const when = (iso: string | null) => (iso ? formatDateParts(iso, { dateStyle: 'short', timeStyle: 'short' }) : '–');

function copy(text: string, what: string) {
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(t('copied', { what })))
    .catch(() => toast.error(t('copyFailed')));
}

/** Settings → A2A: publish Hive5 agents over the Agent2Agent protocol and connect remote agents. */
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
          if ('enabled' in patch) toast.success(agent.published ? t('published.success', { name: agent.name }) : t('published.withdrawn', { name: agent.name }));
        },
        onError: (err) => toast.error(exposureErrorTitle(a.name, patch), { description: (err as Error).message }),
      },
    );

  return (
    <section className="space-y-3">
      {/* a grouped list (D69): a heading, then one faint well with hairlines */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{t('published.title')}</h3>
          <p className="mt-0.5 text-sm text-muted">
            {t('published.description')}
            {isAdmin && t('published.publicHint')}
          </p>
        </div>
      </div>
      {exposures.isLoading ? (
        <div className="flex justify-center rounded-xl bg-fill p-6">
          <Spinner />
        </div>
      ) : agents.length === 0 ? (
        <ListEmpty icon={<Waypoints />}>{t('published.emptyHint')}</ListEmpty>
      ) : (
        <ul role="list" className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
          {agents.map((a) => (
            <li key={a.agentId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <Avatar name={a.name} src={a.avatar} kind="agent" size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {a.name}
                    {a.published ? <Badge tone="success">{t('published.badge')}</Badge> : <Badge>{t('published.private')}</Badge>}
                    {a.published && !a.cardPublic && (
                      <Badge>
                        <Lock className="mr-1 inline size-3" />
                        {t('published.tokenCard')}
                      </Badge>
                    )}
                  </p>
                  {a.role && <p className="truncate text-xs text-muted">{a.role}</p>}
                  <p className="mt-1 truncate text-xs text-subtle">{t('published.skills', { skills: a.skills.map((s) => s.name).join(', ') || '–' })}</p>
                  {a.published && (
                    <div className="mt-2 flex items-center gap-1">
                      <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs" title={a.cardUrl}>
                        {a.cardUrl}
                      </code>
                      <Button size="icon-sm" variant="ghost" aria-label={t('published.copyCardUrl')} onClick={() => copy(a.cardUrl, t('published.cardUrlWhat'))}>
                        <Copy className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                <Button size="sm" variant="ghost" icon={<FileJson className="size-4" />} onClick={() => setCardOf(a)}>
                  {t('published.card')}
                </Button>
                {a.published && isAdmin && <LabeledSwitch label={t('published.publicCard')} checked={a.cardPublic} disabled={saving.has(a.agentId)} onChange={(v) => toggle(a, { cardPublic: v })} />}
                <LabeledSwitch label={t('published.publish')} checked={a.published} disabled={!isAdmin || saving.has(a.agentId)} onChange={(v) => toggle(a, { enabled: v })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {!isAdmin && agents.length > 0 && <p className="text-xs text-muted">{t('published.adminsOnly')}</p>}
      {cardOf && <CardDialog agent={cardOf} onClose={() => setCardOf(null)} />}
    </section>
  );
}

function exposureErrorTitle(name: string, patch: { enabled: boolean } | { cardPublic: boolean }): string {
  if ('enabled' in patch) return patch.enabled ? t('published.errorPublish', { name }) : t('published.errorWithdraw', { name });
  return t('published.errorCard', { name });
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
      title={t('card.title', { name: agent.name })}
      description={agent.published ? t('card.description') : t('card.preview')}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('close')}
        </Button>
      }
    >
      <div className="space-y-4 text-sm">
        <div className="space-y-2">
          <UrlRow label={t('card.agentCard')} value={agent.cardUrl} />
          <UrlRow label={t('card.endpoint')} value={agent.endpointUrl} />
        </div>
        {card.isLoading ? <Spinner /> : <pre className="max-h-72 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed">{json}</pre>}
        <div>
          <p className="mb-1 flex items-center justify-between text-xs font-medium text-muted">
            {t('card.example')}
            <Button size="icon-sm" variant="ghost" aria-label={t('card.copyExample')} onClick={() => copy(curl, t('card.exampleWhat'))}>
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
        <Button size="icon-sm" variant="ghost" aria-label={t('card.copyValue', { label })} onClick={() => copy(value, label.toLowerCase())}>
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
    <section className="space-y-3">
      {/* a grouped list (D69): a heading, then one faint well with hairlines */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{t('remote.title')}</h3>
          <p className="mt-0.5 text-sm text-muted">
            {t('remote.descriptionBefore')} <code className="font-mono text-xs">@slug</code> {t('remote.descriptionAfter')}
          </p>
        </div>
        {isAdmin && (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
            {t('remote.add')}
          </Button>
        )}
      </div>
      {remote.isLoading ? (
        <div className="flex justify-center rounded-xl bg-fill p-6">
          <Spinner />
        </div>
      ) : agents.length === 0 ? (
        <ListEmpty icon={<Globe />}>{isAdmin ? t('remote.emptyAdmin') : t('remote.emptyMember')}</ListEmpty>
      ) : (
        <ul role="list" className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <Avatar name={a.name} src={a.card?.iconUrl ?? null} kind="agent" size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {a.name}
                    <code className="font-mono text-xs text-muted">@{a.slug}</code>
                    <Badge tone={statusTone(a.status, a.enabled)}>{a.enabled ? STATUS_TEXT[a.status] : t('remote.disabled')}</Badge>
                  </p>
                  {a.card?.description && <p className="line-clamp-2 text-xs text-muted">{a.card.description}</p>}
                  <p className="mt-1 truncate text-xs text-subtle">
                    {[
                      a.card?.provider?.organization,
                      a.card ? `v${a.card.version}` : null,
                      a.card?.protocolVersion ? `A2A ${a.card.protocolVersion}` : null,
                      a.card?.capabilities.streaming ? t('remote.streaming') : null,
                      authLabel(a.auth),
                      t('remote.checked', { when: when(a.lastCheckedAt) }),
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
                  {t('remote.test')}
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('remote.refresh')}
                  loading={refresh.isPending && refresh.variables === a.id}
                  onClick={() =>
                    refresh.mutate(a.id, {
                      onSuccess: ({ remoteAgent }) =>
                        remoteAgent.status === 'ok' ? toast.success(t('remote.refreshed')) : toast.warning(STATUS_TEXT[remoteAgent.status], { description: remoteAgent.statusMessage ?? undefined }),
                      onError: (err) => toast.error(t('remote.refreshFailed'), { description: (err as Error).message }),
                    })
                  }
                >
                  <RefreshCw className="size-4" />
                </Button>
                {isAdmin && (
                  <>
                    <Button size="icon-sm" variant="ghost" aria-label={t('edit')} onClick={() => setEditing(a)}>
                      <Pencil className="size-4" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label={t('delete')} onClick={() => setDeleting(a)}>
                      <Trash2 className="size-4" />
                    </Button>
                    <Switch
                      checked={a.enabled}
                      label={t('remote.enabled')}
                      disabled={update.isPending}
                      onChange={(enabled) => update.mutate({ id: a.id, enabled }, { onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }) })}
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
        title={t('remote.deleteTitle', { name: deleting?.name ?? '' })}
        description={t('remote.deleteDescription')}
        confirmLabel={t('delete')}
        onConfirm={() =>
          deleting &&
          remove.mutate(deleting.id, {
            onSuccess: () => {
              toast.success(t('remote.deleted'));
              setDeleting(null);
            },
            onError: (err) => toast.error(t('remote.deleteFailed'), { description: (err as Error).message }),
          })
        }
      />
    </section>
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
            if (remoteAgent.status === 'ok') toast.success(t('saved'));
            else toast.warning(t('remote.savedBut', { status: STATUS_TEXT[remoteAgent.status] }), { description: remoteAgent.statusMessage ?? undefined });
            onClose();
          },
          onError: (e) => toast.error(t('saveFailed'), { description: (e as Error).message }),
        },
      );
      return;
    }
    create.mutate(toCreateBody(form), {
      onSuccess: ({ remoteAgent }) => {
        toast.success(t('remote.added', { name: remoteAgent.name, slug: remoteAgent.slug }));
        onClose();
      },
      onError: (e) => toast.error(t('remote.addFailed'), { description: (e as Error).message }),
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={agent ? t('form.editTitle', { name: agent.name }) : t('form.addTitle')}
      description={agent ? undefined : t('form.addDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={pending} icon={<Check className="size-4" />} onClick={submit} disabled={touched && !valid}>
            {agent ? t('save') : t('add')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!agent && (
          <Field label={t('form.cardUrl')} help={t('form.cardUrlHelp')} error={err('cardUrl')}>
            {(p) => <Input {...p} value={form.cardUrl} onChange={(e) => set('cardUrl', e.target.value)} placeholder="https://…" inputMode="url" data-autofocus />}
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('form.name')} help={agent ? undefined : t('form.nameHelp')}>
            {(p) => <Input {...p} value={form.name} onChange={(e) => set('name', e.target.value)} />}
          </Field>
          <Field label={t('form.slug')} help={agent ? t('form.slugLocked') : t('form.slugHelp')} error={err('slug')}>
            {(p) => <Input {...p} value={form.slug} disabled={Boolean(agent)} onChange={(e) => set('slug', e.target.value.toLowerCase())} placeholder={t('form.slugPlaceholder')} />}
          </Field>
        </div>
        <Field label={t('form.auth')}>
          {(p) => (
            <Select {...p} value={form.authKind} onChange={(e) => set('authKind', e.target.value as AuthKind)}>
              <option value="none">{t('form.authNone')}</option>
              <option value="bearer">{t('form.authBearer')}</option>
              <option value="api_key">{t('form.authApiKey')}</option>
            </Select>
          )}
        </Field>
        {form.authKind === 'bearer' && (
          <Field label={t('form.token')} help={secretSet ? t('form.tokenSaved') : t('form.tokenEncrypted')} error={err('token')}>
            {(p) => <Input {...p} type="password" autoComplete="off" value={form.token} onChange={(e) => set('token', e.target.value)} placeholder={secretSet ? '••••••••' : ''} />}
          </Field>
        )}
        {form.authKind === 'api_key' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('form.header')} error={err('headerName')}>
              {(p) => <Input {...p} value={form.headerName} onChange={(e) => set('headerName', e.target.value)} />}
            </Field>
            <Field label={t('form.key')} help={secretSet ? t('form.keySaved') : undefined} error={err('key')}>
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
  const [text, setText] = useState(() => t('test.defaultText'));
  const result = test.data;

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={t('test.title', { name: agent.name })}
      description={t('test.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            variant="primary"
            icon={<Play className="size-4" />}
            loading={test.isPending}
            disabled={!text.trim()}
            onClick={() => test.mutate({ id: agent.id, text: text.trim() }, { onError: (e) => toast.error(t('test.failed'), { description: (e as Error).message }) })}
          >
            {t('test.send')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('test.message')}>{(p) => <Textarea {...p} value={text} onChange={(e) => setText(e.target.value)} rows={3} />}</Field>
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
          <p className="mb-2 text-xs font-medium text-muted">{t('test.recent')}</p>
          {tasks.isLoading ? (
            <Spinner />
          ) : (tasks.data ?? []).length === 0 ? (
            <p className="text-xs text-subtle">{t('test.none')}</p>
          ) : (
            <ul className="max-h-60 divide-y divide-border overflow-auto rounded-lg border border-border">
              {(tasks.data ?? []).slice(0, 10).map((task) => (
                <li key={task.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                  <Badge tone={taskTone(task.state)}>{TASK_STATE_TEXT[task.state]}</Badge>
                  <span className="min-w-0 flex-1 truncate" title={task.input}>
                    {task.input}
                  </span>
                  <span className="shrink-0 text-subtle">{when(task.createdAt)}</span>
                  {(task.state === 'working' || task.state === 'submitted' || task.state === 'input-required') && (
                    <Button size="sm" variant="ghost" loading={cancel.isPending && cancel.variables === task.id} onClick={() => cancel.mutate(task.id)}>
                      {t('cancel')}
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
        {task.taskId && <span className="truncate font-mono">{t('test.taskId', { id: task.taskId })}</span>}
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
