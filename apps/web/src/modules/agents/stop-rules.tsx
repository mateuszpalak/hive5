import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, OctagonPause, Plus, Trash2 } from 'lucide-react';
import { parseStopPattern, type AgentStopRule, type Id, type StopRuleInfo, type StopRulesListing } from '@hive/contracts';
import { api, ProjectOverrideRow, useServerCapability, useSession, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Dialog, Field, Input, ListEmpty, ListGroup, ListSection, Select, Spinner, toast } from '@/ui';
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

/** a row of a stop-rule list: a `ListRow`'s geometry, but the pattern, examples and chips wrap onto more lines */
const ROW = 'flex min-h-12 min-w-0 items-start gap-3 px-4 py-2.5';

function BuiltinRow({ rule }: { rule: StopRuleInfo }) {
  return (
    <li className={ROW}>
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
    <li className={ROW}>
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

/** D63: a new stop rule is a dialog form, [Cancel] [Add rule] in the footer */
function AddStopRuleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { projects } = useSession();
  const add = useAddStopRule();
  const formId = useId();
  const [label, setLabel] = useState('');
  const [pattern, setPattern] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [touched, setTouched] = useState(false);
  const parsed = pattern.trim() ? parseStopPattern(pattern) : null;
  const patternError = touched && parsed && !parsed.ok ? parsed.reason : add.error ? (add.error as Error).message : undefined;

  const close = () => {
    onClose();
    add.reset();
    setLabel('');
    setPattern('');
    setDescription('');
    setProjectId('');
    setTouched(false);
  };
  const submit = () => {
    setTouched(true);
    if (!label.trim() || !parsed?.ok) return;
    add.mutate({ label: label.trim(), pattern: pattern.trim(), ...(description.trim() ? { description: description.trim() } : {}), projectId: projectId || null }, { onSuccess: close });
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      persistent={add.isPending}
      title={t('stop.new')}
      description={t('stop.orgManage')}
      footer={
        <>
          <Button variant="ghost" disabled={add.isPending} onClick={close}>
            {t('cancel')}
          </Button>
          {/* a long form: the primary stays on and marks what needs fixing (D63) */}
          <Button type="submit" form={formId} variant="primary" icon={<Plus className="size-4" />} loading={add.isPending}>
            {t('stop.add')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="space-y-4"
        aria-label={t('stop.new')}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t('stop.command')} help={t('stop.commandHelp')} error={patternError}>
          {(p) => (
            <Input
              {...p}
              data-autofocus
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
      </form>
    </Dialog>
  );
}

/** Settings › Stop rules: two flat sections (D69), the built-in rules and the organisation's own */
export function StopRulesPanel() {
  const supported = useServerCapability('stop-rules') !== false;
  const query = useStopRules();
  const [adding, setAdding] = useState(false);
  if (!supported)
    return (
      <ListSection title={t('stop.title')}>
        <ListEmpty>{t('stop.unsupported')}</ListEmpty>
      </ListSection>
    );
  const data = query.data;
  const addButton = (primary: boolean) => (
    <Button variant={primary ? 'primary' : 'outline'} icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
      {t('stop.add')}
    </Button>
  );
  return (
    <div className="space-y-8">
      <ListSection title={t('stop.title')} description={t('stop.description')}>
        {query.isLoading ? (
          <Spinner />
        ) : query.error || !data ? (
          <ListEmpty>{t('stop.loadFailed')}</ListEmpty>
        ) : (
          <ListGroup aria-label={t('stop.builtin')}>
            {data.builtin.map((r) => (
              <BuiltinRow key={r.id} rule={r} />
            ))}
          </ListGroup>
        )}
      </ListSection>
      {data && (
        <ListSection title={t('stop.orgTitle')} description={data.canManage ? t('stop.orgManage') : t('stop.orgMember')} actions={data.canManage && data.custom.length > 0 && addButton(false)}>
          {data.custom.length ? (
            <ListGroup aria-label={t('stop.orgList')}>
              {data.custom.map((r) => (
                <CustomRow key={r.id} rule={r} canManage={data.canManage} />
              ))}
            </ListGroup>
          ) : (
            <ListEmpty action={data.canManage && addButton(true)}>{t('stop.orgEmpty')}</ListEmpty>
          )}
        </ListSection>
      )}
      {data?.canManage && <AddStopRuleDialog open={adding} onClose={() => setAdding(false)} />}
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
