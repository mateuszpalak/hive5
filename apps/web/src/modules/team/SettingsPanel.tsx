import { useEffect, useState } from 'react';
import type { LimitVisibility, TeamSettings, TeamSettingsBody } from '@hive/contracts';
import { api, RunnerField, useSession } from '@/shell';
import { Button, Field, Input, ListSection, Select, SettingsWell, Spinner, Switch, toast } from '@/ui';
import { useQuery } from '@tanstack/react-query';
import type { OrgMembersResponse } from '@hive/contracts';
import { useSaveTeamSettings, useTeamSettings } from './api';
import { teamMessages } from './messages';

function useMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: ['team', 'members', org.id], queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`), staleTime: 60_000 });
}

/** Settings → Team limits: who sees my Claude limits, do I accept requests, auto-accept rules. */
export function TeamSettingsPanel() {
  const { t } = teamMessages.useT();
  const { user } = useSession();
  const settings = useTeamSettings();
  const save = useSaveTeamSettings();
  const members = useMembers();
  const [draft, setDraft] = useState<TeamSettings | null>(null);
  useEffect(() => {
    if (settings.data && !draft) setDraft(settings.data);
  }, [settings.data, draft]);
  if (!draft) return <Spinner />;
  const others = (members.data?.members ?? []).filter((m) => m.userId !== user.id);
  const set = <K extends keyof TeamSettings>(k: K, v: TeamSettings[K]) => setDraft({ ...draft, [k]: v });
  const toggle = (k: 'selectedUserIds' | 'autoAcceptFrom', id: string) => set(k, draft[k].includes(id) ? draft[k].filter((x) => x !== id) : [...draft[k], id]);
  // each section's well has its own Save in its footer row (DESIGN.md "Settings sections"); the body
  // is a partial patch, so a section saves only its own fields and keeps the other section's draft
  const submit = (section: 'share' | 'requests') => {
    const body: TeamSettingsBody =
      section === 'share'
        ? { visibility: draft.visibility, selectedUserIds: draft.selectedUserIds }
        : {
            acceptsRequests: draft.acceptsRequests,
            autoAcceptFrom: draft.autoAcceptFrom,
            autoAcceptMinFree5h: draft.autoAcceptMinFree5h,
            autoAcceptMaxTurns: draft.autoAcceptMaxTurns,
            defaultRunner: draft.defaultRunner,
          };
    save.mutate(body, {
      onSuccess: () => toast.success(t('saved')),
      onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
    });
  };
  const saveButton = (section: 'share' | 'requests') => (
    <Button variant="primary" loading={save.isPending && 'visibility' in (save.variables ?? {}) === (section === 'share')} disabled={save.isPending} onClick={() => submit(section)}>
      {t('save')}
    </Button>
  );
  return (
    <div className="space-y-8">
      <ListSection
        title={t('share.title')}
        description={t('share.description')}
        actions={
          <a href="/team">
            <Button variant="ghost">{t('teamLimits')}</Button>
          </a>
        }
      >
        <SettingsWell actions={saveButton('share')}>
          <Field label={t('share.field')}>
            {(p) => (
              <Select {...p} value={draft.visibility} onChange={(e) => set('visibility', e.target.value as LimitVisibility)}>
                <option value="nobody">{t('share.nobody')}</option>
                <option value="selected">{t('share.selected')}</option>
                <option value="org">{t('share.org')}</option>
              </Select>
            )}
          </Field>
          {draft.visibility === 'selected' && (
            <ul className="grid gap-1 sm:grid-cols-2">
              {others.map((m) => (
                <li key={m.userId}>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={draft.selectedUserIds.includes(m.userId)} onChange={() => toggle('selectedUserIds', m.userId)} />
                    {m.user?.name || m.user?.email}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </SettingsWell>
      </ListSection>
      <ListSection title={t('requests.title')} description={t('requests.description')}>
        <SettingsWell actions={saveButton('requests')}>
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={draft.acceptsRequests} onChange={(v) => set('acceptsRequests', v)} label={t('requests.switch')} />
            {t('requests.accepts')}
          </label>
          <RunnerField label={t('requests.defaultRunner')} value={draft.defaultRunner} onChange={(v) => set('defaultRunner', v ?? 'my-device')} />
          <div>
            <p className="text-sm font-medium">{t('requests.autoFrom')}</p>
            <ul className="mt-1 grid gap-1 sm:grid-cols-2">
              {others.map((m) => (
                <li key={m.userId}>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" disabled={!draft.acceptsRequests} checked={draft.autoAcceptFrom.includes(m.userId)} onChange={() => toggle('autoAcceptFrom', m.userId)} />
                    {m.user?.name || m.user?.email}
                  </label>
                </li>
              ))}
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('requests.minFree')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  max={100}
                  value={draft.autoAcceptMinFree5h ?? ''}
                  onChange={(e) => set('autoAcceptMinFree5h', e.target.value === '' ? null : Number(e.target.value))}
                  placeholder={t('requests.always')}
                />
              )}
            </Field>
            <Field label={t('requests.maxTurns')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={200}
                  value={draft.autoAcceptMaxTurns ?? ''}
                  onChange={(e) => set('autoAcceptMaxTurns', e.target.value === '' ? null : Number(e.target.value))}
                  placeholder={t('byDefault')}
                />
              )}
            </Field>
          </div>
        </SettingsWell>
      </ListSection>
    </div>
  );
}
