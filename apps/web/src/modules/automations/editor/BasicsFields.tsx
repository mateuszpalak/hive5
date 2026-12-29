import { useSession } from '@/shell';
import { Field, Input, Select, Switch } from '@/ui';
import type { Draft } from '../logic';
import type { AutomationOptions } from '../types';
import { automationsMessages } from '../messages';
import { automationPageMessages } from '../page.messages';
import type { UpdateDraft } from './parts';
import { wizardMessages } from './wizard.messages';

const { t: tr } = automationsMessages;
const { t: tp } = automationPageMessages;
const { t } = wizardMessages;

export function NameField({ value, onChange, error, help }: { value: string; onChange: (name: string) => void; error: string | undefined; help?: string | undefined }) {
  return (
    <Field label={tr('name')} error={error} help={help}>
      {(p) => <Input {...p} value={value} onChange={(e) => onChange(e.target.value)} placeholder={tr('eGDailyDigestAt')} />}
    </Field>
  );
}

export function RunsForFields({ draft, update, options }: { draft: Draft; update: UpdateDraft; options: AutomationOptions | undefined }) {
  const { user, projects, hasRole } = useSession();
  const members = options?.members ?? [{ id: user.id, name: user.name, email: user.email }];
  const owner = members.find((m) => m.id === draft.ownerId);
  const changeOwner = (ownerId: string) => update({ ownerId, ...(draft.runWhere && ownerId !== draft.ownerId ? { runWhere: null } : {}) });
  return (
    <div className="flex flex-col gap-3.5">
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
        <Field label={tr('runsOnBehalfOf')} help={draft.ownerId === user.id ? undefined : tp('ownerTurnsOn')}>
          {(p) => (
            <Select {...p} value={draft.ownerId} onChange={(e) => changeOwner(e.target.value)} disabled={!hasRole('admin')}>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name || m.email}
                  {m.id === user.id ? ` (${tr('you')})` : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <p className="text-sm">{t('payer', { name: owner?.name || owner?.email || '–' })}</p>
    </div>
  );
}

export function EnabledField({ draft, update, hint }: { draft: Draft; update: UpdateDraft; hint?: string | undefined }) {
  return (
    <label className="flex items-center gap-3 text-sm">
      <Switch checked={draft.enabled} onChange={(enabled) => update({ enabled })} label={tr('on')} />
      <span>
        {tr('on')}
        {hint && <span className="block text-small text-muted">{hint}</span>}
      </span>
    </label>
  );
}
