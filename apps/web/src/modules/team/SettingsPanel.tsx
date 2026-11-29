import { useEffect, useState } from 'react';
import type { LimitVisibility, TeamSettings } from '@hive/contracts';
import { api, RunnerSelect, useSession } from '@/shell';
import { Button, Card, CardHeader, Field, Input, Select, Spinner, Switch, toast } from '@/ui';
import { useQuery } from '@tanstack/react-query';
import type { OrgMembersResponse } from '@hive/contracts';
import { useSaveTeamSettings, useTeamSettings } from './api';

function useMembers() {
  const { org } = useSession();
  return useQuery({ queryKey: ['team', 'members', org.id], queryFn: () => api.get<OrgMembersResponse>(`/api/orgs/${org.id}/members`), staleTime: 60_000 });
}

/** Ustawienia → Limity zespołu: who sees my Claude limits, do I accept requests, auto-accept rules. */
export function TeamSettingsPanel() {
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
  const submit = () =>
    save.mutate(draft, {
      onSuccess: () => toast.success('Zapisano'),
      onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
    });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Udostępnianie limitów Claude" description="Kto widzi Twoje okna 5 h / 7 dni w „Limity zespołu”. Domyślnie nikt." />
        <div className="space-y-3 p-4">
          <Field label="Pokazuj moje limity">
            {(p) => (
              <Select {...p} value={draft.visibility} onChange={(e) => set('visibility', e.target.value as LimitVisibility)}>
                <option value="nobody">Nikomu</option>
                <option value="selected">Wybranym osobom</option>
                <option value="org">Całej organizacji</option>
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
        </div>
      </Card>
      <Card>
        <CardHeader title="Zlecenia od zespołu" description="Przyjęta praca wykonuje się na Twoim koncie Claude (i opcjonalnie urządzeniu); widzisz ją i możesz przerwać w każdej chwili." />
        <div className="space-y-3 p-4">
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={draft.acceptsRequests} onChange={(v) => set('acceptsRequests', v)} label="Przyjmuję zlecenia" />
            Przyjmuję prośby o wykonanie pracy
          </label>
          <Field label="Domyślnie wykonuj na">{(p) => <RunnerSelect {...p} value={draft.defaultRunner} onChange={(v) => set('defaultRunner', v ?? 'server')} />}</Field>
          <div>
            <p className="text-sm font-medium">Automatycznie przyjmuj zlecenia od…</p>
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
            <Field label="…gdy mam wolne co najmniej (% okna 5 h)">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  max={100}
                  value={draft.autoAcceptMinFree5h ?? ''}
                  onChange={(e) => set('autoAcceptMinFree5h', e.target.value === '' ? null : Number(e.target.value))}
                  placeholder="zawsze"
                />
              )}
            </Field>
            <Field label="Maks. tur automatycznie przyjętej pracy">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={200}
                  value={draft.autoAcceptMaxTurns ?? ''}
                  onChange={(e) => set('autoAcceptMaxTurns', e.target.value === '' ? null : Number(e.target.value))}
                  placeholder="domyślnie"
                />
              )}
            </Field>
          </div>
        </div>
      </Card>
      <div className="flex justify-end gap-2">
        <a href="/team">
          <Button variant="ghost">Limity zespołu</Button>
        </a>
        <Button variant="primary" loading={save.isPending} onClick={submit}>
          Zapisz
        </Button>
      </div>
    </div>
  );
}
