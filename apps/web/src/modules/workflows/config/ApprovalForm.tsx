import { Field, Input, Select, Switch } from '@/ui';
import { ROLE_OPTIONS } from '../gate-logic';
import { workflowsMessages } from '../messages';
import { LockNote, Section, str, TemplateArea, type FormProps } from './form-parts';
import { useSyncedDraft } from './use-synced-draft';

const { t: tr } = workflowsMessages;

export const approvalLockMessage = () => tr('approvalLock');

export function ApprovalForm({ config, set, catalog, nodeIds, locked }: FormProps) {
  const approvers = config['approvers'];
  const mode = Array.isArray(approvers) ? 'specific' : approvers === 'project_admins' || approvers === 'org_admins' ? 'admins' : 'starter';
  const selected = new Set(Array.isArray(approvers) ? approvers.map(String) : []);
  const required = Array.isArray(config['requiredArtifacts']) ? config['requiredArtifacts'].map(String) : [];
  const [requiredText, setRequiredText] = useSyncedDraft(() => required.join(', '), required.join(','));
  return (
    <fieldset disabled={locked} className="space-y-4">
      {locked && <LockNote>{approvalLockMessage()}</LockNote>}
      <Section title={tr('whoApproves')}>
        <Select aria-label={tr('approvers')} value={mode} onChange={(e) => set('approvers', e.target.value === 'specific' ? [] : e.target.value === 'admins' ? 'project_admins' : 'starter')}>
          <option value="starter">{tr('thePersonWhoStartsThe')}</option>
          <option value="admins">{tr('organizationAdmins')}</option>
          <option value="specific">{tr('selectedPeople')}</option>
        </Select>
        {mode === 'specific' && (
          <div className="max-h-48 space-y-0.5 overflow-y-auto rounded-xl bg-fill p-1">
            {(catalog?.members ?? []).map((m) => (
              <label key={m.id} className="flex min-h-control-md cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-sm hover:bg-hover">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-accent)]"
                  checked={selected.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(m.id);
                    else next.delete(m.id);
                    set('approvers', [...next]);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{m.name}</span>
                <span className="text-xs text-subtle">{m.email}</span>
              </label>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">{tr('everyoneMustAgree')}</span>
          <Switch checked={config['mode'] === 'all'} label={tr('everyoneMustApprove')} onChange={(v) => set('mode', v ? 'all' : undefined)} />
        </div>
      </Section>
      <Section title={tr('criteria')}>
        <Field label={tr('requestTitle')}>{(p) => <Input {...p} value={str(config['title'])} placeholder={tr('eGPlanApproval')} onChange={(e) => set('title', e.target.value || undefined)} />}</Field>
        <TemplateArea label={tr('acceptanceCriteria')} value={str(config['criteria'])} onChange={(v) => set('criteria', v)} nodeIds={nodeIds} rows={4} placeholder={tr('thePlanCoversRisksAnd')} />
        <Field label={tr('requiredArtifacts')} help={tr('artifactNamesCommaSeparatedThat')}>
          {(p) => (
            <Input
              {...p}
              value={requiredText}
              placeholder={tr('prdPlan')}
              onChange={(e) => setRequiredText(e.target.value)}
              onBlur={() =>
                set(
                  'requiredArtifacts',
                  requiredText
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                )
              }
            />
          )}
        </Field>
      </Section>
      <GateRulesSection config={config} set={set} catalog={catalog} />
      <Section title={tr('afterRejection')}>
        <Select aria-label={tr('afterRejection')} value={config['onReject'] === 'fail' ? 'fail' : 'route'} onChange={(e) => set('onReject', e.target.value)}>
          <option value="route">{tr('takeTheRejectedPathE')}</option>
          <option value="fail">{tr('endTheRunWithAn')}</option>
        </Select>
        <p className="text-xs text-muted">{tr('connectTheGateToThe')}</p>
      </Section>
    </fieldset>
  );
}

function GateRulesSection({ config, set, catalog }: Pick<FormProps, 'config' | 'set' | 'catalog'>) {
  const list = (key: string) =>
    Array.isArray(config[key])
      ? (config[key] as unknown[]).map(String)
      : typeof config[key] === 'string'
        ? String(config[key])
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : [];
  const roles = new Set(list('requiredRoles'));
  const users = new Set(list('requiredUsers'));
  const checks = list('requiredChecks');
  const [checksText, setChecksText] = useSyncedDraft(() => checks.join(', '), checks.join(','));
  const toggle = (key: string, current: Set<string>, id: string, on: boolean) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    set(key, next.size ? [...next] : undefined);
  };
  return (
    <Section title={tr('gateRules')}>
      <p className="text-xs text-muted">{tr('anAgentNeverReplacesHuman')}</p>
      <div className="space-y-1">
        <div className="text-sm font-medium">{tr('approvalRequiredFromAPerson')}</div>
        {ROLE_OPTIONS.filter((r) => r.value !== 'member').map((r) => (
          <label key={r.value} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-accent" checked={roles.has(r.value)} onChange={(e) => toggle('requiredRoles', roles, r.value, e.target.checked)} />
            {r.label}
          </label>
        ))}
      </div>
      <details className="rounded-xl bg-fill px-3 py-2" open={users.size > 0}>
        <summary className="cursor-pointer text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
          {tr('requiredPeople')}
          {users.size ? ` (${users.size})` : ''}
        </summary>
        <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
          {(catalog?.members ?? []).map((m) => (
            <label key={m.id} className="flex min-h-control-sm cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-hover">
              <input type="checkbox" className="size-4 accent-accent" checked={users.has(m.id)} onChange={(e) => toggle('requiredUsers', users, m.id, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
            </label>
          ))}
        </div>
      </details>
      <Field label={tr('requiredCiChecks')} help={tr('namesOfGithubChecksE')}>
        {(p) => (
          <Input
            {...p}
            value={checksText}
            placeholder={tr('buildTest')}
            onChange={(e) => setChecksText(e.target.value)}
            onBlur={() => {
              const next = [
                ...new Set(
                  checksText
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean),
                ),
              ];
              set('requiredChecks', next.length ? next : undefined);
            }}
          />
        )}
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">
          {tr('independentReview')}
          <span className="block text-xs text-muted">{tr('thePersonWhoStartedThe')}</span>
        </span>
        <Switch checked={config['independentReview'] === true} label={tr('independentReview')} onChange={(v) => set('independentReview', v ? true : undefined)} />
      </div>
    </Section>
  );
}
