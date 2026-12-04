import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, OctagonPause, Plus, Trash2 } from 'lucide-react';
import { parseStopPattern, type AgentStopRule, type Id, type StopRuleInfo, type StopRulesListing } from '@hive/contracts';
import { api, ProjectOverrideRow, useServerCapability, useSession, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Card, CardHeader, Field, Input, Select, Spinner, toast } from '@/ui';
import { relativeTime } from './format';
import { rulesMessages } from './rules.messages';

const { t } = rulesMessages;

/**
 * PLQ-434 Settings › Stop rules: the built-in stop rules (always on, can't be switched
 * off) and the organisation's own patterns (admins add and remove them). A matching tool call
 * always waits for a person, also for agents with "full access" and despite "Always allow".
 */

export const stopRuleKeys = {
  list: (orgId: Id) => ['agents', 'stop-rules', orgId] as const,
  all: ['agents', 'stop-rules'] as const,
};

export function useStopRules() {
  const { org } = useSession();
  const supported = useServerCapability('stop-rules') !== false;
  return useQuery({
    queryKey: stopRuleKeys.list(org.id),
    enabled: supported,
    queryFn: () => api.get<StopRulesListing>('/api/agents/stop-rules'),
  });
}

function useAddStopRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { label: string; pattern: string; description?: string; projectId?: Id | null }) => api.post<{ rule: AgentStopRule }>('/api/agents/stop-rules', body),
    onSuccess: ({ rule }) => {
      toast.success(t('stop.added'), { description: t('stop.addedHint', { pattern: rule.pattern }) });
      void qc.invalidateQueries({ queryKey: stopRuleKeys.all });
    },
  });
}

function useRemoveStopRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: Id) => api.delete<{ rule: AgentStopRule }>(`/api/agents/stop-rules/${id}`),
    onSuccess: () => {
      toast.success(t('stop.removed'));
      void qc.invalidateQueries({ queryKey: stopRuleKeys.all });
    },
    onError: (err) => toast.error(t('stop.removeFailed'), { description: (err as Error).message }),
  });
}

function BuiltinRow({ rule }: { rule: StopRuleInfo }) {
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <OctagonPause className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium text-fg">{rule.label}</p>
        <p className="text-xs text-muted">{rule.description}</p>
        {rule.examples && rule.examples.length > 0 && (
          <p className="text-xs text-subtle">
            {t('stop.example')}{' '}
            {rule.examples.slice(0, 3).map((ex, i) => (
              <span key={ex}>
                {i > 0 ? ', ' : ''}
                <code className="font-mono text-[12px] [overflow-wrap:anywhere] text-muted">{ex}</code>
              </span>
            ))}
          </p>
        )}
      </div>
      <Badge tone="neutral" className="shrink-0">
        <Lock aria-hidden /> {t('stop.builtinBadge')}
      </Badge>
    </li>
  );
}

function CustomRow({ rule, canManage }: { rule: AgentStopRule; canManage: boolean }) {
  const remove = useRemoveStopRule();
  return (
    <li className="flex min-w-0 items-start gap-3 py-2.5">
      <OctagonPause className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-medium text-fg">{rule.label}</p>
        <p className="font-mono text-[13px] [overflow-wrap:anywhere] text-fg">{rule.pattern}</p>
        {rule.description && <p className="text-xs text-muted">{rule.description}</p>}
        <div className="flex flex-wrap items-center gap-1">
          <Badge tone="neutral">{rule.projectId ? t('stop.project', { name: rule.projectName ?? '–' }) : t('stop.org')}</Badge>
          <span className="text-xs text-muted">
            {rule.createdByName ? `${rule.createdByName}, ` : ''}
            {relativeTime(rule.createdAt)}
          </span>
        </div>
      </div>
      {canManage && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Trash2 className="size-4" />}
          loading={remove.isPending}
          aria-label={t('stop.removeRule', { rule: rule.label })}
          onClick={() => remove.mutate(rule.id)}
          className="shrink-0"
        >
          {t('delete')}
        </Button>
      )}
    </li>
  );
}

function AddStopRuleForm({ onDone }: { onDone: () => void }) {
  const { projects } = useSession();
  const add = useAddStopRule();
  const [label, setLabel] = useState('');
  const [pattern, setPattern] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [touched, setTouched] = useState(false);
  const parsed = pattern.trim() ? parseStopPattern(pattern) : null;
  const patternError = touched && parsed && !parsed.ok ? parsed.reason : add.error ? (add.error as Error).message : undefined;

  const submit = () => {
    setTouched(true);
    if (!label.trim() || !parsed?.ok) return;
    add.mutate({ label: label.trim(), pattern: pattern.trim(), ...(description.trim() ? { description: description.trim() } : {}), projectId: projectId || null }, { onSuccess: onDone });
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-surface-2/50 p-3"
      aria-label={t('stop.new')}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onDone();
      }}
    >
      <Field label={t('stop.command')} help={t('stop.commandHelp')} error={patternError}>
        {(p) => (
          <Input
            {...p}
            autoFocus
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder="docker system prune"
            className="font-mono"
            maxLength={300}
          />
        )}
      </Field>
      <Field label={t('stop.name')} help={t('stop.nameHelp')} error={touched && !label.trim() ? t('stop.nameRequired') : undefined}>
        {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('stop.namePlaceholder')} maxLength={120} />}
      </Field>
      <Field label={t('stop.why')}>{(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('stop.whyPlaceholder')} maxLength={500} />}</Field>
      <Field label={t('stop.where')}>
        {(p) => (
          <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">{t('stop.wholeOrg')}</option>
            {projects.map((pr) => (
              <option key={pr.id} value={pr.id}>
                {t('projectOption', { name: pr.name })}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="primary" icon={<Plus className="size-4" />} loading={add.isPending}>
          {t('stop.add')}
        </Button>
        <Button size="sm" variant="ghost" disabled={add.isPending} onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

/** Settings › Stop rules */
export function StopRulesPanel() {
  const supported = useServerCapability('stop-rules') !== false;
  const query = useStopRules();
  const [adding, setAdding] = useState(false);
  if (!supported)
    return (
      <Card>
        <CardHeader title={t('stop.title')} description={t('stop.unsupported')} />
      </Card>
    );
  const data = query.data;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('stop.title')} description={t('stop.description')} />
        <div className="px-4 pb-2">
          {query.isLoading ? (
            <Spinner />
          ) : query.error || !data ? (
            <p className="pb-2 text-sm text-muted">{t('stop.loadFailed')}</p>
          ) : (
            <ul className="divide-y divide-border" aria-label={t('stop.builtin')}>
              {data.builtin.map((r) => (
                <BuiltinRow key={r.id} rule={r} />
              ))}
            </ul>
          )}
        </div>
      </Card>
      {data && (
        <Card>
          <CardHeader
            title={t('stop.orgTitle')}
            description={data.canManage ? t('stop.orgManage') : t('stop.orgMember')}
            actions={
              data.canManage && !adding ? (
                <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                  {t('stop.add')}
                </Button>
              ) : undefined
            }
          />
          <div className="space-y-3 px-4 pb-3">
            {adding && <AddStopRuleForm onDone={() => setAdding(false)} />}
            {data.custom.length ? (
              <ul className="divide-y divide-border" aria-label={t('stop.orgList')}>
                {data.custom.map((r) => (
                  <CustomRow key={r.id} rule={r} canManage={data.canManage} />
                ))}
              </ul>
            ) : (
              !adding && <p className="text-sm text-muted">{t('stop.orgEmpty')}</p>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}

/** PLQ-602 `project.settings`: the project's own stop rules, read only, with a link to Settings → Stop rules. */
export function ProjectStopRulesSummary({ projectId }: ProjectSlotProps) {
  const supported = useServerCapability('stop-rules') !== false;
  const query = useStopRules();
  if (!supported) return null;
  const own = query.data?.custom.filter((r) => r.projectId === projectId) ?? [];
  return (
    <ProjectOverrideRow icon={OctagonPause} title={t('stop.title')} tab="agents-stop-rules" state={query.isLoading ? 'loading' : query.data ? 'ready' : 'error'}>
      {own.length ? (
        <ul className="flex flex-wrap gap-1">
          {own.map((r) => (
            <li key={r.id} className="min-w-0">
              <Badge tone="neutral" title={r.pattern} className="max-w-full [overflow-wrap:anywhere]">
                {r.label}
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">{t('stop.projectNone')}</p>
      )}
    </ProjectOverrideRow>
  );
}
