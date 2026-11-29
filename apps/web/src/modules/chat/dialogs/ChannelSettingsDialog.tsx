import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, LogOut, UserPlus } from 'lucide-react';
import type { Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, ConfirmDialog, Dialog, Field, Input, Select, Spinner, Tabs, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { isDirect } from '../format';
import { useMentionCandidates } from '../hooks';
import type { ChannelSummary } from '../types';
import { MemberRow, NotificationLevelField, RunnerField } from '../panel/fields';
import { afterDaysLabel } from '../ttl';
import { MemberPicker } from './MemberPicker';
import { RouterSettings } from './RouterSettings';
import { TtlField } from './TtlField';

type Tab = 'about' | 'members' | 'agents';
/** 'runner' opens „Informacje” focused on where the agents work */
type Initial = Tab | 'runner';

export function ChannelSettingsDialog({
  open,
  onClose,
  channel,
  canManage,
  showRunner = false,
  initialTab = 'about',
}: {
  open: boolean;
  onClose: () => void;
  channel: ChannelSummary;
  canManage: boolean;
  /** offer „Gdzie pracują agenci” (members of a live channel or an agent DM) */
  showRunner?: boolean;
  initialTab?: Initial;
}) {
  const { org, user, projects } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const candidates = useMentionCandidates();
  const [tab, setTab] = useState<Tab>(initialTab === 'runner' ? 'about' : initialTab);
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic);
  const [projectId, setProjectId] = useState(channel.projectId ?? '');
  const [ttlDays, setTtlDays] = useState<number | null>(channel.ttlDays ?? null);
  const [adding, setAdding] = useState<Mention[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const direct = isDirect(channel);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab === 'runner' ? 'about' : initialTab);
    setName(channel.name);
    setTopic(channel.topic);
    setProjectId(channel.projectId ?? '');
    setTtlDays(channel.ttlDays ?? null);
    setShowAdd(false);
    setAdding([]);
    // reset only when (re)opened for a channel — not on every cache update
  }, [open, channel.id, initialTab]); // eslint-disable-line react-hooks/exhaustive-deps

  const members = useQuery({ queryKey: chatKeys.members(channel.id), queryFn: () => chatApi.members(channel.id), enabled: open });
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.members(channel.id) });
  };

  const save = useMutation({
    mutationFn: () =>
      chatApi.updateChannel(channel.id, {
        ...(name !== channel.name ? { name } : {}),
        ...(topic !== channel.topic ? { topic } : {}),
        ...((projectId || null) !== channel.projectId ? { projectId: projectId || null } : {}),
        ...(ttlDays !== (channel.ttlDays ?? null) ? { ttlDays } : {}),
      }),
    onSuccess: () => {
      invalidate();
      toast.success('Zapisano ustawienia kanału');
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => chatApi.updateChannel(channel.id, { archived }),
    onSuccess: (c) => {
      invalidate();
      toast.success(c.archivedAt ? `Zarchiwizowano #${c.name}` : `Przywrócono #${c.name}`);
      if (c.archivedAt) onClose();
    },
    onError: (err) => toast.error('Nie udało się', { description: (err as Error).message }),
  });
  const add = useMutation({
    mutationFn: () => chatApi.addMembers(channel.id, adding),
    onSuccess: () => {
      invalidate();
      setAdding([]);
      setShowAdd(false);
      toast.success('Dodano do kanału');
    },
    onError: (err) => toast.error('Nie udało się dodać', { description: (err as Error).message }),
  });
  const remove = useMutation({
    mutationFn: (m: Mention) => chatApi.removeMember(channel.id, m),
    onSuccess: invalidate,
    onError: (err) => toast.error('Nie udało się usunąć', { description: (err as Error).message }),
  });
  const leave = useMutation({
    mutationFn: () => chatApi.leave(channel.id),
    onSuccess: () => {
      invalidate();
      setConfirmLeave(false);
      onClose();
      toast.success(direct ? 'Opuszczono rozmowę' : `Opuszczono #${channel.name}`);
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error('Nie udało się opuścić', { description: (err as Error).message }),
  });

  const dirty = name !== channel.name || topic !== channel.topic || (projectId || null) !== channel.projectId || ttlDays !== (channel.ttlDays ?? null);
  const canInvite = !direct && !channel.archivedAt && (channel.isMember || canManage);
  const canLeave = channel.isMember && !channel.isDefault && channel.kind !== 'dm';

  return (
    <>
      <Dialog open={open} onClose={onClose} size="lg" title={direct ? 'Szczegóły rozmowy' : `#${channel.name}`} {...(channel.topic ? { description: channel.topic } : {})}>
        <Tabs<Tab>
          className="mb-4"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'about', label: 'Informacje' },
            { id: 'members', label: 'Członkowie', badge: <span className="text-xs text-subtle">{channel.memberCount}</span> },
            // idea F3: opt-in answers without an @mention (channels only)
            ...(direct ? [] : [{ id: 'agents' as const, label: 'Bez wzmianki' }]),
          ]}
        />
        {tab === 'agents' && !direct ? (
          <RouterSettings channel={channel} canManage={canManage} members={members.data} />
        ) : tab === 'about' ? (
          <div className="space-y-4">
            {!direct && (
              <>
                <Field label="Nazwa">{(p) => <Input {...p} value={name} disabled={!canManage} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
                <Field label="Temat">{(p) => <Textarea {...p} value={topic} disabled={!canManage} maxLength={250} rows={2} onChange={(e) => setTopic(e.target.value)} />}</Field>
                {projects.length > 0 && (
                  <Field label="Projekt">
                    {(p) => (
                      <Select {...p} value={projectId} disabled={!canManage} onChange={(e) => setProjectId(e.target.value)}>
                        <option value="">— cała organizacja —</option>
                        {projects.map((pr) => (
                          <option key={pr.id} value={pr.id}>
                            {pr.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
                {!channel.isDefault && (canManage || channel.ttlDays != null) && <TtlField value={ttlDays} onChange={setTtlDays} disabled={!canManage || !!channel.archivedAt} />}
                {canManage && (
                  <div className="flex justify-end">
                    <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                      Zapisz zmiany
                    </Button>
                  </div>
                )}
              </>
            )}
            {channel.isMember && <NotificationLevelField channel={channel} />}
            {showRunner && <RunnerField channel={channel} autoFocus={initialTab === 'runner'} />}
            <div className="space-y-2 rounded-xl border border-border p-3 text-sm">
              <div className="text-muted">
                {channel.kind === 'public' && 'Kanał publiczny — każdy w organizacji może go znaleźć i dołączyć.'}
                {channel.kind === 'private' && 'Kanał prywatny — widoczny tylko dla członków.'}
                {channel.kind === 'dm' && 'Rozmowa prywatna 1:1.'}
                {channel.kind === 'group_dm' && 'Prywatna rozmowa grupowa.'}
                {channel.isDefault && ' Do tego kanału należą wszyscy członkowie organizacji.'}
                {channel.archivedAt && channel.archiveReason === 'ttl' && channel.ttlDays && ` Zarchiwizowany automatycznie ${afterDaysLabel(channel.ttlDays)} bez aktywności.`}
              </div>
              <div className="flex flex-wrap gap-2">
                {canLeave && (
                  <Button variant="outline" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirmLeave(true)}>
                    {direct ? 'Opuść rozmowę' : 'Opuść kanał'}
                  </Button>
                )}
                {canManage && !channel.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={channel.archivedAt ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                    loading={archive.isPending}
                    onClick={() => archive.mutate(!channel.archivedAt)}
                  >
                    {channel.archivedAt ? 'Przywróć kanał' : 'Zarchiwizuj kanał'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {canInvite &&
              (showAdd ? (
                <div className="space-y-2 rounded-xl border border-border p-3">
                  <MemberPicker candidates={candidates} value={adding} onChange={setAdding} exclude={(members.data ?? []).map((m) => ({ kind: m.kind, id: m.id }))} autoFocus />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setShowAdd(false)}>
                      Anuluj
                    </Button>
                    <Button variant="primary" size="sm" disabled={!adding.length} loading={add.isPending} onClick={() => add.mutate()}>
                      Dodaj {adding.length > 0 && `(${adding.length})`}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button variant="outline" icon={<UserPlus className="size-4" />} onClick={() => setShowAdd(true)}>
                  Dodaj osoby lub agentów
                </Button>
              ))}
            {members.isLoading ? (
              <div className="grid place-items-center py-8">
                <Spinner />
              </div>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {(members.data ?? []).map((m) => (
                  <MemberRow
                    key={`${m.kind}:${m.id}`}
                    m={m}
                    isMe={m.kind === 'user' && m.id === user.id}
                    canRemove={canManage && !(m.kind === 'user' && m.id === user.id) && !(channel.isDefault && m.kind === 'user')}
                    onRemove={() => remove.mutate({ kind: m.kind, id: m.id })}
                    // the profile opens in the right sidebar (PLQ-463): the dialog steps aside
                    onOpenProfile={onClose}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => leave.mutate()}
        loading={leave.isPending}
        danger
        title={direct ? 'Opuścić rozmowę?' : `Opuścić #${channel.name}?`}
        description={channel.kind === 'private' || direct ? 'Aby wrócić, ktoś będzie musiał Cię ponownie zaprosić.' : 'Możesz wrócić w każdej chwili.'}
        confirmLabel="Opuść"
      />
    </>
  );
}
