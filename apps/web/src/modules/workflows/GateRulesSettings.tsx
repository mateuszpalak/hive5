import { useEffect, useMemo, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { ShieldCheck, Trash2 } from 'lucide-react';
import type { Id, OrgRole } from '@hive/contracts';
import { ProjectOverrideRow, useSession, type ProjectSlotProps } from '@/shell';
import { Badge, Button, Field, Input, ListSection, Select, SettingsWell, Spinner, Switch, pillClass, toast } from '@/ui';
import { useCatalog, useDeleteProjectGateRules, useGateRules, useSaveGateRules } from './api';
import { formFromRules, ROLE_OPTIONS, rulesFromForm, rulesSummary, type RuleForm } from './gate-logic';
import type { GateRulesRow } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

/**
 * Settings → Gate rules (PLAN §15.1 p.12): organization and project defaults of the gate
 * rules card. Admins edit them; they apply to gates opened from now on (a running gate keeps the
 * rules it opened with). Levels only add requirements; a project or workflow cannot weaken the
 * organization's rules.
 */
export function GateRulesSettings() {
  const { projects } = useSession();
  const q = useGateRules();
  // PLQ-602: the project dialog links here with `?project=` to open that project's rules
  const linked = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['project'] });
  const [picked, setProjectId] = useState<Id | ''>(() => (typeof linked === 'string' ? linked : ''));
  useEffect(() => {
    if (typeof linked === 'string') setProjectId(linked);
  }, [linked]);
  // checked on every render: the session's project list may still be loading when the tab opens
  const projectId = projects.some((p) => p.id === picked) ? picked : '';
  if (q.isLoading) {
    return (
      <div className="grid place-items-center py-12">
        <Spinner />
      </div>
    );
  }
  if (!q.data) return <p className="text-sm text-danger">{t('couldNotLoadTheGate')}</p>;
  const { org, projects: projectRules, canEdit } = q.data;
  const selected = projectRules.find((r) => r.projectId === projectId) ?? null;
  return (
    <div className="space-y-8">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ShieldCheck className="size-4 text-accent" />
          {t('approvalGateRules')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('defaultRequirementsOfEveryGate')}</p>
        {!canEdit && <p className="mt-2 text-sm text-muted">{t('anOrganizationAdminCanChange')}</p>}
      </div>

      <RuleSetEditor key={`org:${org?.updatedAt ?? ''}`} title={t('organization')} description={t('theyApplyInEveryProject')} row={org} projectId={null} canEdit={canEdit} />

      <ListSection title={t('project')} description={t('extraRequirementsForGatesIn')}>
        {projectRules.length > 0 && (
          // projects with their own rules: pills that pick the project (D69: a small row of choices)
          <ul className="flex flex-wrap gap-1.5" aria-label={t('projectsWithTheirOwnRules')}>
            {projectRules.map((r) => (
              <li key={r.projectId}>
                <button type="button" aria-pressed={r.projectId === projectId} onClick={() => setProjectId(r.projectId!)} className={pillClass(r.projectId === projectId)}>
                  {projects.find((p) => p.id === r.projectId)?.name ?? t('project')}
                </button>
              </li>
            ))}
          </ul>
        )}
        {/* the picker stays outside the editor's well: the editor remounts per project, the picker keeps focus */}
        <Field label={t('pickAProject')} className="max-w-sm">
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">–</option>
              {projects.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {projectId && (
          <RuleSetEditor
            key={`${projectId}:${selected?.updatedAt ?? ''}`}
            title={projects.find((p) => p.id === projectId)?.name ?? t('project')}
            row={selected}
            projectId={projectId}
            canEdit={canEdit}
            bare
          />
        )}
      </ListSection>
    </div>
  );
}

function RuleSetEditor({
  title,
  description,
  row,
  projectId,
  canEdit,
  bare = false,
}: {
  title: string;
  description?: string;
  row: GateRulesRow | null;
  projectId: Id | null;
  canEdit: boolean;
  /** only the well (inside the project section); otherwise the editor is its own section */
  bare?: boolean;
}) {
  const catalog = useCatalog();
  const save = useSaveGateRules();
  const remove = useDeleteProjectGateRules();
  const [form, setForm] = useState<RuleForm>(() => formFromRules(row?.rules));
  useEffect(() => setForm(formFromRules(row?.rules)), [row?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const members = catalog.data?.members ?? [];
  const memberName = (id: string) => members.find((m) => m.id === id)?.name ?? t('user');
  const { rules, error } = useMemo(() => rulesFromForm(form), [form]);
  const summary = rulesSummary(row?.rules, memberName);
  const patch = (p: Partial<RuleForm>) => setForm((f) => ({ ...f, ...p }));
  const toggleRole = (role: OrgRole, on: boolean) => patch({ requiredRoles: on ? [...new Set([...form.requiredRoles, role])] : form.requiredRoles.filter((r) => r !== role) });
  const toggleUser = (id: Id, on: boolean) => patch({ requiredUserIds: on ? [...new Set([...form.requiredUserIds, id])] : form.requiredUserIds.filter((u) => u !== id) });
  const onSave = async () => {
    if (error) return;
    try {
      await save.mutateAsync({ projectId, rules });
      toast.success(t('gateRulesSaved'), { description: title });
    } catch (err) {
      toast.error(t('couldNotSaveTheRules'), { description: (err as Error).message });
    }
  };
  // the form sits in the faint well, its actions in the well's footer row (DESIGN.md "Settings sections");
  // deleting a project's rules is destructive, so it sits at the far left of that row
  const well = (
    <SettingsWell
      actionsStart={
        canEdit &&
        projectId &&
        row && (
          <Button
            variant="ghost"
            icon={<Trash2 className="size-4" />}
            loading={remove.isPending}
            onClick={() =>
              void remove.mutateAsync(projectId).then(
                () => toast.success(t('projectRulesDeleted')),
                (err: Error) => toast.error(t('couldNotDeleteTheRules'), { description: err.message }),
              )
            }
          >
            {t('deleteProjectRules')}
          </Button>
        )
      }
      actions={
        canEdit && (
          <Button variant="primary" disabled={!!error} loading={save.isPending} onClick={() => void onSave()}>
            {t('save')}
          </Button>
        )
      }
    >
      <div className="flex flex-wrap gap-1.5" aria-label={t('currentRules')}>
        {summary.length ? summary.map((line) => <Badge key={line}>{line}</Badge>) : <span className="text-xs text-muted">{t('noExtraRules')}</span>}
      </div>
      <fieldset disabled={!canEdit} className="space-y-4">
        <Field label={t('minimumNumberOfHumanApprovals')} help={t('emptyTheGateSettingsDecide')} error={error ?? undefined}>
          {(p) => (
            <Input {...p} inputMode="numeric" className="max-w-32" value={form.minApprovals} placeholder={t('eG2')} onChange={(e) => patch({ minApprovals: e.target.value.replace(/[^\d]/g, '') })} />
          )}
        </Field>
        <div className="space-y-1">
          <div className="text-sm font-medium">{t('approvalRequiredFromAPerson')}</div>
          {ROLE_OPTIONS.filter((r) => r.value !== 'member').map((r) => (
            <label key={r.value} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-accent" checked={form.requiredRoles.includes(r.value)} onChange={(e) => toggleRole(r.value, e.target.checked)} />
              {r.label}
            </label>
          ))}
        </div>
        <details className="rounded-lg border border-border-faint bg-surface p-2" open={form.requiredUserIds.length > 0}>
          <summary className="cursor-pointer text-sm font-medium">
            {t('requiredPeople')}
            {form.requiredUserIds.length ? ` (${form.requiredUserIds.length})` : ''}
          </summary>
          <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto">
            {members.map((m) => (
              <label key={m.id} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm">
                <input type="checkbox" className="size-4 accent-accent" checked={form.requiredUserIds.includes(m.id)} onChange={(e) => toggleUser(m.id, e.target.checked)} />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="hidden text-xs text-subtle sm:inline">{m.email}</span>
              </label>
            ))}
          </div>
        </details>
        <Field label={t('requiredCiChecks')} help={t('namesOfGithubChecksComma')}>
          {(p) => <Input {...p} value={form.requiredChecks} placeholder={t('buildTestPayments')} onChange={(e) => patch({ requiredChecks: e.target.value })} />}
        </Field>
        <Field label={t('requiredArtifacts')} help={t('namesOfArtifactsThatMust')}>
          {(p) => <Input {...p} value={form.requiredArtifacts} placeholder={t('planTestReport')} onChange={(e) => patch({ requiredArtifacts: e.target.value })} />}
        </Field>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">
            {t('independentReview')}
            <span className="block text-xs text-muted">{t('theAuthorOfTheWork')}</span>
          </span>
          <Switch checked={form.independentReview} label={t('independentReview')} onChange={(v) => patch({ independentReview: v })} />
        </div>
      </fieldset>
    </SettingsWell>
  );
  // the organization's rules are a flat section (D69): the heading, then the form in the faint well
  if (bare) return well;
  return (
    <ListSection title={title} description={description}>
      {well}
    </ListSection>
  );
}

/** PLQ-602 `project.settings`: the project's extra gate rules, read only, with a link to Settings → Gate rules. */
export function ProjectGateRulesSummary({ projectId }: ProjectSlotProps) {
  const q = useGateRules();
  const catalog = useCatalog();
  const members = catalog.data?.members ?? [];
  const rules = q.data?.projects.find((r) => r.projectId === projectId)?.rules;
  const summary = rulesSummary(rules, (id) => members.find((m) => m.id === id)?.name ?? t('user'));
  return (
    <ProjectOverrideRow icon={ShieldCheck} title={t('settingsPanel')} tab="workflows-gate-rules" search={{ project: projectId }} state={q.isLoading ? 'loading' : q.data ? 'ready' : 'error'}>
      {summary.length ? (
        <div className="flex flex-wrap gap-1">
          {summary.map((line) => (
            <Badge key={line}>{line}</Badge>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted">{t('projectNoExtraRules')}</p>
      )}
    </ProjectOverrideRow>
  );
}
