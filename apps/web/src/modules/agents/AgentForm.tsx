import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Bot, Laptop, Plug, Sparkles, Trash2 } from 'lucide-react';
import {
  DEFAULT_AGENT_GUARDS,
  DEFAULT_AGENT_NETWORK,
  DEFAULT_AGENT_INVOCATION_POLICY,
  DEFAULT_PROVIDER,
  type AgentGuardSettings,
  isGuideAgent,
  errorMessage,
  optionalErrorMessage,
} from '@hive/contracts';
import { FormBar, useBreadcrumbTail, useLeaveGuard, useSession } from '@/shell';
import { ConfirmDialog, EmptyState, Field, Input, Select, Spinner, Switch, Textarea, toast } from '@/ui';
import { useAgent, useAgentOptions, useDeleteAgent, useRunnerDevices, useSaveAgent, type AgentTemplateSource } from './api';
import { ChipsInput } from './components';
import { InvocationPolicyField, PermissionsField, Picker } from './form-fields';
import { AvatarPicker } from './AvatarPicker';
import { FormSection as Section, FormWithIndex } from './FormSections';
import { NetworkAccessField } from './network';
import { PlanFirstSwitch, providerPlanSupport } from './plan-first';
import { ProviderModelFields } from './ProviderFields';
import { ReviewModelField } from './ReviewModelField';
import type { AgentDetails, AgentFormValues } from './types';
import { formMessages } from './form.messages';

const { t: tr } = formMessages;

const traitSuggestions = () => tr('traitSuggestions').split(', ');

export function defaultValues(agent?: AgentDetails | null): AgentFormValues {
  return {
    name: agent?.name ?? '',
    avatar: agent?.avatar ?? '',
    role: agent?.role ?? '',
    description: agent?.description ?? '',
    persona: agent?.persona ?? '',
    traits: agent?.traits ?? [],
    instructions: agent?.instructions ?? '',
    model: agent?.model ?? 'sonnet',
    provider: agent?.provider ?? DEFAULT_PROVIDER,
    skills: agent?.skills ?? [],
    apps: agent?.apps ?? [],
    permissions: agent?.permissions ?? 'ask_first',
    knowledgeScope: agent?.knowledgeScope ?? { kind: 'org' },
    runnerTarget: 'my-device',
    invocationPolicy: agent?.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY,
    guards: agent?.guards ?? DEFAULT_AGENT_GUARDS,
    planFirst: agent?.planFirst ?? false,
    reviewModels: agent?.reviewModels?.length ? agent.reviewModels : null,
    network: agent?.network ?? DEFAULT_AGENT_NETWORK,
  };
}

export function GuardsField({ value, onChange }: { value: AgentGuardSettings; onChange: (v: AgentGuardSettings) => void }) {
  const row = (label: string, help: string, control: ReactNode) => (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted">{help}</p>
      </div>
      {control}
    </div>
  );
  return (
    <div className="space-y-3">
      {row(
        tr('guards.todo'),
        tr('guards.todoHelp'),
        <div className="flex items-center gap-2">
          {value.todoContinuation.enabled && (
            <Select
              value={String(value.todoContinuation.maxPerPrompt)}
              onChange={(e) => onChange({ ...value, todoContinuation: { ...value.todoContinuation, maxPerPrompt: Number(e.target.value) } })}
              className="w-auto"
              aria-label={tr('guards.todoTimes')}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {tr('guards.max', { n })}
                </option>
              ))}
            </Select>
          )}
          <Switch
            label={tr('guards.todo')}
            checked={value.todoContinuation.enabled}
            onChange={(on) => onChange({ ...value, todoContinuation: { enabled: on, maxPerPrompt: value.todoContinuation.maxPerPrompt || 3 } })}
          />
        </div>,
      )}
      {row(tr('guards.reply'), tr('guards.replyHelp'), <Switch label={tr('guards.reply')} checked={value.replyGuard} onChange={(on) => onChange({ ...value, replyGuard: on })} />)}
      {row(
        tr('guards.reinject'),
        tr('guards.reinjectHelp'),
        <Switch label={tr('guards.reinject')} checked={value.reinjectAfterCompact} onChange={(on) => onChange({ ...value, reinjectAfterCompact: on })} />,
      )}
    </div>
  );
}

export function WhereFields({
  knowledgeScope,
  storedRunner,
  onChange,
}: {
  knowledgeScope: AgentFormValues['knowledgeScope'];
  storedRunner?: string | null | undefined;
  onChange: (patch: Partial<Pick<AgentFormValues, 'knowledgeScope'>>) => void;
}) {
  const { projects } = useSession();
  const devices = useRunnerDevices();
  const legacy = storedRunner && storedRunner !== 'my-device' ? storedRunner : null;
  const legacyName = legacy?.startsWith('device:') ? (devices.data ?? []).find((d) => `device:${d.id}` === legacy)?.name : null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={tr('where.scope')} help={tr('where.scopeHelp')}>
        {(p) => (
          <Select
            {...p}
            value={knowledgeScope.kind === 'project' ? knowledgeScope.projectId : 'org'}
            onChange={(e) => onChange({ knowledgeScope: e.target.value === 'org' ? { kind: 'org' } : { kind: 'project', projectId: e.target.value } })}
          >
            <option value="org">{tr('where.org')}</option>
            {projects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {tr('where.project', { name: pr.name })}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="space-y-1.5" data-testid="agent-runs-on">
        <p className="text-sm font-medium">{tr('where.runs')}</p>
        <p className="flex items-start gap-2 rounded-lg border border-border-faint bg-surface px-3 py-2 text-sm">
          <Laptop className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <span>{tr('where.payerDevice')}</span>
        </p>
        <p className="text-xs text-muted">{tr('where.payerDeviceHelp')}</p>
        {legacy && (
          <p className="text-xs text-muted" data-testid="agent-legacy-runner">
            {legacy === 'server' ? tr('where.legacyServer') : tr('where.legacyDevice', { name: legacyName ?? tr('where.unknownDevice') })}
          </p>
        )}
      </div>
    </div>
  );
}

export interface AgentFormStatus {
  dirty: boolean;
  pending: boolean;
}

export function AgentForm({
  id,
  agent,
  initial,
  template,
  onSaved,
  onStatus,
}: {
  id: string;
  agent?: AgentDetails | null;
  initial?: AgentFormValues;
  template?: AgentTemplateSource;
  onSaved: (a: AgentDetails) => void;
  onStatus: (status: AgentFormStatus) => void;
}) {
  const { user } = useSession();
  const options = useAgentOptions();
  const save = useSaveAgent(agent?.id, template);
  const [baseline, setBaseline] = useState<AgentFormValues>(() => (agent ? defaultValues(agent) : (initial ?? defaultValues())));
  const [v, setV] = useState<AgentFormValues>(baseline);
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => {
    const next = agent ? defaultValues(agent) : (initial ?? defaultValues());
    setBaseline(next);
    setV(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id]);
  const dirty = JSON.stringify(v) !== JSON.stringify(baseline);
  useEffect(() => onStatus({ dirty, pending: save.isPending }), [onStatus, dirty, save.isPending]);
  const set = <K extends keyof AgentFormValues>(key: K, value: AgentFormValues[K]) => setV((prev) => ({ ...prev, [key]: value }));

  const providers = options.data?.providers ?? [];

  const submit = () => {
    if (!v.name.trim()) {
      setNameError(tr('save.nameRequired'));
      return;
    }
    const values = v.planFirst && providerPlanSupport(providers, v.provider).status === 'unsupported' ? { ...v, planFirst: false } : v;
    save.mutate(values, {
      onSuccess: (saved) => {
        toast.success(agent ? tr('save.saved') : tr('save.created', { name: saved.name }));
        onSaved(saved);
      },
      onError: (err) => toast.error(tr('save.failed'), { description: errorMessage(err) }),
    });
  };

  return (
    <form
      id={id}
      className="space-y-6 pb-8"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Section section="identity" title={tr('section.identity')} description={tr('section.identityHelp')}>
        <AvatarPicker value={v.avatar} onChange={(a) => set('avatar', a)} name={v.name || tr('agent')} seed={agent?.slug || v.name || tr('agent')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('field.name')} error={nameError}>
            {(p) => (
              <Input
                {...p}
                value={v.name}
                onChange={(e) => {
                  set('name', e.target.value);
                  setNameError(null);
                }}
                placeholder={tr('field.namePlaceholder')}
                maxLength={80}
                data-autofocus
              />
            )}
          </Field>
          <Field label={tr('field.role')} help={tr('field.roleHelp')}>
            {(p) => <Input {...p} value={v.role} onChange={(e) => set('role', e.target.value)} placeholder={tr('field.rolePlaceholder')} maxLength={200} />}
          </Field>
        </div>
        <Field label={tr('field.description')} help={tr('field.descriptionHelp')}>
          {(p) => <Textarea {...p} value={v.description} onChange={(e) => set('description', e.target.value)} maxLength={2000} />}
        </Field>
      </Section>

      <Section section="personality" title={tr('section.personality')} description={tr('section.personalityHelp')}>
        <Field label={tr('field.traits')} help={tr('field.traitsHelp')}>
          {(p) => <ChipsInput id={p.id} value={v.traits} onChange={(t) => set('traits', t)} placeholder={tr('field.traitsPlaceholder')} />}
        </Field>
        <div className="flex flex-wrap gap-1">
          {traitSuggestions()
            .filter((t) => !v.traits.includes(t))
            .map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => set('traits', [...v.traits, t])}
                className="rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-fg"
              >
                + {t}
              </button>
            ))}
        </div>
        <Field label={tr('field.persona')}>
          {(p) => <Textarea {...p} value={v.persona} onChange={(e) => set('persona', e.target.value)} placeholder={tr('field.personaPlaceholder')} maxLength={4000} />}
        </Field>
      </Section>

      <Section section="instructions" title={tr('section.instructions')} description={tr('section.instructionsHelp')}>
        <Textarea
          value={v.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          className="min-h-56 font-mono text-[13px]"
          placeholder={tr('field.instructionsPlaceholder')}
          aria-label={tr('section.instructions')}
        />
      </Section>

      <Section section="model" title={tr('section.model')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <ProviderModelFields providers={providers} provider={v.provider} model={v.model} onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))} />
        </div>
        <PermissionsField value={v.permissions} onChange={(p) => set('permissions', p)} />
        <PlanFirstSwitch checked={v.planFirst} onChange={(on) => set('planFirst', on)} support={providerPlanSupport(providers, v.provider)} />
        <WhereFields knowledgeScope={v.knowledgeScope} storedRunner={agent?.runnerTarget} onChange={(patch) => setV((prev) => ({ ...prev, ...patch }))} />
        <NetworkAccessField value={v.network} onChange={(n) => set('network', n)} provider={v.provider} saved={agent?.network} />
      </Section>

      <Section section="review" title={tr('section.review')} description={tr('section.reviewHelp')}>
        <ReviewModelField providers={providers} value={v.reviewModels} onChange={(r) => set('reviewModels', r)} />
      </Section>

      <Section section="guards" title={tr('section.guards')} description={tr('section.guardsHelp')}>
        <InvocationPolicyField value={v.invocationPolicy} onChange={(p) => set('invocationPolicy', p)} ownerId={agent ? (agent.ownerId ?? agent.authorId) : user.id} />
        <GuardsField value={v.guards} onChange={(g) => set('guards', g)} />
      </Section>

      <Section section="skills" title={tr('section.skills')} description={tr('section.skillsHelp')}>
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker
            options={options.data?.skills ?? []}
            value={v.skills}
            onChange={(s) => set('skills', s)}
            icon={<Sparkles />}
            emptyText={tr('skills.empty')}
            kindLabel={tr('skills.kind')}
            addLabel={tr('skills.add')}
          />
        )}
      </Section>

      <Section section="apps" title={tr('section.apps')} description={tr('section.appsHelp')}>
        {options.isLoading ? (
          <Spinner />
        ) : (
          <Picker
            options={options.data?.apps ?? []}
            value={v.apps}
            onChange={(a) => set('apps', a)}
            icon={<Plug />}
            emptyText={tr('apps.empty')}
            kindLabel={tr('apps.kind')}
            addLabel={tr('apps.add')}
          />
        )}
      </Section>
    </form>
  );
}

export function AgentEditorPage() {
  const params = useParams({ strict: false }) as { agentId?: string };
  const navigate = useNavigate();
  const { data, isLoading, error } = useAgent(params.agentId);
  const remove = useDeleteAgent();
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<AgentFormStatus>({ dirty: false, pending: false });
  const guard = useLeaveGuard(status.dirty);
  const agent = params.agentId ? data?.agent : null;
  useBreadcrumbTail(...(params.agentId ? [agent && { label: agent.name, to: '/agents/$agentId', params: { agentId: agent.id } }, tr('editor.crumb')] : [tr('newAgent')]));

  if (params.agentId && isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (params.agentId && (error || !agent)) return <EmptyState className="h-full" icon={<Bot />} title={tr('editor.notFound')} description={optionalErrorMessage(error)} />;

  const leave = () => void (agent ? navigate({ to: '/agents/$agentId', params: { agentId: agent.id } }) : navigate({ to: '/agents' }));
  return (
    <div className="flex h-full flex-col">
      <FormBar
        title={agent ? tr('editor.title', { name: agent.name }) : tr('newAgent')}
        onCancel={leave}
        primary={{
          label: agent ? tr('save.save') : tr('save.create'),
          form: AGENT_FORM_ID,
          loading: status.pending,
          disabled: !!agent && !status.dirty,
        }}
        more={agent && !isGuideAgent(agent) ? [{ label: tr('delete'), icon: <Trash2 className="size-4" />, danger: true, onSelect: () => setConfirm(true) }] : undefined}
      />
      <div className="flex-1 overflow-y-auto">
        <FormWithIndex>
          <AgentForm
            id={AGENT_FORM_ID}
            agent={agent}
            onStatus={setStatus}
            onSaved={(a) => {
              guard.allowLeave();
              void navigate({ to: '/agents/$agentId', params: { agentId: a.id } });
            }}
          />
        </FormWithIndex>
      </div>
      {guard.dialog}
      {agent && (
        <ConfirmDialog
          open={confirm}
          onClose={() => setConfirm(false)}
          danger
          loading={remove.isPending}
          title={tr('delete.title', { name: agent.name })}
          description={tr('delete.description')}
          confirmLabel={tr('delete.confirm')}
          onConfirm={() =>
            remove.mutate(agent, {
              onSuccess: () => {
                toast.success(tr('delete.done'));
                guard.allowLeave();
                void navigate({ to: '/agents' });
              },
              onError: (err) => toast.error(tr('delete.failed'), { description: errorMessage(err) }),
            })
          }
        />
      )}
    </div>
  );
}

export const AGENT_FORM_ID = 'agent-form';
