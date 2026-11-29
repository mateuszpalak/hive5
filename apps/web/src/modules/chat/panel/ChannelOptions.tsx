import { useEffect, useState } from 'react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, LogOut, UserPlus } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVEL_LABELS, channelRouterSettings, type Mention } from '@hive/contracts';
import { ModuleSlot, slotEntries, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Disclosure, Field, Input, Select, Spinner, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { AppearanceControls } from '../appearance/AppearanceControls';
import { useChatAppearance } from '../appearance/appearance';
import { effectiveLevel } from '../components/NotificationMenu';
import { MemberPicker } from '../dialogs/MemberPicker';
import { RouterSettings } from '../dialogs/RouterSettings';
import { TtlField } from '../dialogs/TtlField';
import { useMentionCandidates } from '../hooks';
import { afterDaysLabel } from '../ttl';
import type { ChannelSummary } from '../types';
import { MemberRow, NotificationLevelField, RunnerField } from './fields';

/** what kind of conversation this is, in one sentence */
export function kindSentence(channel: ChannelSummary): string {
  const parts = [
    channel.kind === 'public'
      ? 'Kanał publiczny — każdy w organizacji może go znaleźć i dołączyć.'
      : channel.kind === 'private'
        ? 'Kanał prywatny — widoczny tylko dla członków.'
        : channel.kind === 'dm'
          ? 'Rozmowa prywatna 1:1.'
          : 'Prywatna rozmowa grupowa.',
  ];
  if (channel.isDefault) parts.push('Do tego kanału należą wszyscy członkowie organizacji.');
  if (channel.archivedAt) parts.push(channel.archiveReason === 'ttl' && channel.ttlDays ? `Zarchiwizowany automatycznie ${afterDaysLabel(channel.ttlDays)} bez aktywności.` : 'Zarchiwizowany.');
  return parts.join(' ');
}

/** „Wygląd rozmowy” — the person's own chat look, applied to the conversation next to the panel. */
function AppearanceSection() {
  const [appearance, set] = useChatAppearance();
  const router = useRouter();
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">Tylko dla Ciebie, we wszystkich rozmowach i na każdym urządzeniu. Zmiany widać od razu.</p>
      <AppearanceControls value={appearance} onChange={set} />
      <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => router.history.push('/settings?tab=appearance')}>
        Otwórz w Ustawieniach
      </Button>
    </div>
  );
}

/** name, topic, project and „Kanał tymczasowy” — channel owners and admins */
function ChannelSettingsForm({ channel }: { channel: ChannelSummary }) {
  const { org, projects } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic);
  const [projectId, setProjectId] = useState(channel.projectId ?? '');
  const [ttlDays, setTtlDays] = useState<number | null>(channel.ttlDays ?? null);
  // follow the saved values (a save, a realtime update by someone else)
  useEffect(() => {
    setName(channel.name);
    setTopic(channel.topic);
    setProjectId(channel.projectId ?? '');
    setTtlDays(channel.ttlDays ?? null);
  }, [channel.id, channel.name, channel.topic, channel.projectId, channel.ttlDays]);

  const dirty = name !== channel.name || topic !== channel.topic || (projectId || null) !== channel.projectId || ttlDays !== (channel.ttlDays ?? null);
  const save = useMutation({
    mutationFn: () =>
      chatApi.updateChannel(channel.id, {
        ...(name !== channel.name ? { name } : {}),
        ...(topic !== channel.topic ? { topic } : {}),
        ...((projectId || null) !== channel.projectId ? { projectId: projectId || null } : {}),
        ...(ttlDays !== (channel.ttlDays ?? null) ? { ttlDays } : {}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
      toast.success('Zapisano ustawienia kanału');
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <Field label="Nazwa">{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Temat">{(p) => <Textarea {...p} value={topic} maxLength={250} rows={2} onChange={(e) => setTopic(e.target.value)} />}</Field>
      {projects.length > 0 && (
        <Field label="Projekt">
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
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
      {!channel.isDefault && <TtlField value={ttlDays} onChange={setTtlDays} disabled={!!channel.archivedAt} />}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={!dirty} loading={save.isPending}>
          Zapisz zmiany
        </Button>
      </div>
    </form>
  );
}

/**
 * The channel's options in the right sidebar (PLQ-464) — what used to hide under the header's „⋯”
 * menu and the „Szczegóły kanału” dialog: notifications, members, the channel's settings, how its
 * agents work (answers without an @mention, autonomy, runner), the person's chat look, and leaving
 * or archiving (both confirmed).
 */
export function ChannelOptions({ channel, canManage, showRunner, canWrite }: { channel: ChannelSummary; canManage: boolean; showRunner: boolean; canWrite: boolean }) {
  const { org, user, projects } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const candidates = useMentionCandidates();
  const [adding, setAdding] = useState<Mention[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [confirm, setConfirm] = useState<null | 'leave' | 'archive'>(null);
  const archived = Boolean(channel.archivedAt);

  const members = useQuery({ queryKey: chatKeys.members(channel.id), queryFn: () => chatApi.members(channel.id) });
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
    void qc.invalidateQueries({ queryKey: chatKeys.members(channel.id) });
  };

  const archive = useMutation({
    mutationFn: (value: boolean) => chatApi.updateChannel(channel.id, { archived: value }),
    onSuccess: (c) => {
      invalidate();
      setConfirm(null);
      toast.success(c.archivedAt ? `Zarchiwizowano #${c.name}` : `Przywrócono #${c.name}`);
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
      setConfirm(null);
      toast.success(`Opuszczono #${channel.name}`);
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error('Nie udało się opuścić', { description: (err as Error).message }),
  });

  const canInvite = !archived && (channel.isMember || canManage);
  const canLeave = channel.isMember && !channel.isDefault;
  const canArchive = canManage && !channel.isDefault;
  const router = channelRouterSettings(channel.agentRouter);
  const project = channel.projectId ? projects.find((p) => p.id === channel.projectId) : undefined;
  const slotProps = { channelId: channel.id, channelName: channel.name, canWrite, archived };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="truncate text-base font-semibold">#{channel.name}</p>
        {channel.topic && <p className="text-sm text-pretty text-muted">{channel.topic}</p>}
        <p className="text-xs text-subtle">
          {kindSentence(channel)}
          {project && ` Projekt: ${project.name}.`}
        </p>
      </div>

      <div className="divide-y divide-border border-y border-border">
        {channel.isMember && (
          <Disclosure title="Powiadomienia" trailing={CHANNEL_NOTIFICATION_LEVEL_LABELS[effectiveLevel(channel)]} defaultOpen storageKey="chat.options.notifications">
            <NotificationLevelField channel={channel} label="Powiadamiaj mnie o" />
          </Disclosure>
        )}

        <Disclosure title="Członkowie" trailing={<span className="tabular-nums">{channel.memberCount}</span>} defaultOpen storageKey="chat.options.members">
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
                <Button variant="outline" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setShowAdd(true)}>
                  Dodaj osoby lub agentów
                </Button>
              ))}
            {members.isLoading ? (
              <div className="grid place-items-center py-6">
                <Spinner />
              </div>
            ) : members.isError ? (
              <p className="text-xs text-danger">Nie udało się wczytać członków. {(members.error as Error).message}</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                {(members.data ?? []).map((m) => (
                  <MemberRow
                    key={`${m.kind}:${m.id}`}
                    m={m}
                    isMe={m.kind === 'user' && m.id === user.id}
                    canRemove={canManage && !(m.kind === 'user' && m.id === user.id) && !(channel.isDefault && m.kind === 'user')}
                    onRemove={() => remove.mutate({ kind: m.kind, id: m.id })}
                  />
                ))}
              </ul>
            )}
          </div>
        </Disclosure>

        {canManage && (
          <Disclosure title="Ustawienia kanału" storageKey="chat.options.settings">
            <ChannelSettingsForm channel={channel} />
          </Disclosure>
        )}

        {/* idea F3: opt-in answers without an @mention */}
        <Disclosure
          title="Odpowiedzi bez @wzmianki"
          trailing={<Badge tone={router.enabled ? 'success' : 'neutral'}>{router.enabled ? 'Włączone' : 'Wyłączone'}</Badge>}
          storageKey="chat.options.router"
        >
          <RouterSettings channel={channel} canManage={canManage} members={members.data} />
        </Disclosure>

        {/* other modules' sections (the agents module: the channel's autonomy level) */}
        {slotEntries('channel.options').length > 0 && <ModuleSlot name="channel.options" props={slotProps} />}

        {showRunner && (
          <Disclosure title="Gdzie pracują agenci" trailing={channel.agentRunner ? 'Wybrany komputer' : 'Domyślnie'} storageKey="chat.options.runner">
            <RunnerField channel={channel} label="Komputer" />
          </Disclosure>
        )}

        <Disclosure title="Wygląd rozmowy" storageKey="chat.options.appearance">
          <AppearanceSection />
        </Disclosure>
      </div>

      {(canLeave || canArchive) && (
        <div className="flex flex-wrap gap-2">
          {canLeave && (
            <Button variant="outline" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirm('leave')}>
              Opuść kanał
            </Button>
          )}
          {canArchive &&
            (archived ? (
              <Button variant="outline" size="sm" icon={<ArchiveRestore className="size-4" />} loading={archive.isPending} onClick={() => archive.mutate(false)}>
                Przywróć kanał
              </Button>
            ) : (
              <Button variant="outline" size="sm" icon={<Archive className="size-4" />} onClick={() => setConfirm('archive')}>
                Zarchiwizuj kanał
              </Button>
            ))}
        </div>
      )}

      <ConfirmDialog
        open={confirm === 'leave'}
        onClose={() => setConfirm(null)}
        onConfirm={() => leave.mutate()}
        loading={leave.isPending}
        danger
        title={`Opuścić #${channel.name}?`}
        description={channel.kind === 'private' ? 'Aby wrócić, ktoś będzie musiał Cię ponownie zaprosić.' : 'Możesz wrócić w każdej chwili.'}
        confirmLabel="Opuść"
      />
      <ConfirmDialog
        open={confirm === 'archive'}
        onClose={() => setConfirm(null)}
        onConfirm={() => archive.mutate(true)}
        loading={archive.isPending}
        danger
        title={`Zarchiwizować #${channel.name}?`}
        description="Kanał będzie tylko do odczytu dla wszystkich. Właściciel kanału albo administrator może go później przywrócić."
        confirmLabel="Zarchiwizuj"
      />
    </div>
  );
}
