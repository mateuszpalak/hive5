import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, LogOut, UserPlus } from 'lucide-react';
import { channelRouterSettings, type Mention } from '@hive/contracts';
import { ModuleSlot, slotEntries, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Disclosure, Field, Input, Select, Spinner, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { effectiveLevel, LEVEL_LABELS } from '../components/NotificationMenu';
import { MemberPicker } from '../dialogs/MemberPicker';
import { RouterSettings } from '../dialogs/RouterSettings';
import { TtlField } from '../dialogs/TtlField';
import { useMentionCandidates } from '../hooks';
import type { ChannelSummary } from '../types';
import { AppearanceSection, kindSentence, MemberRow, NotificationLevelField, RunnerField } from './fields';
import { chatPanelMessages } from './messages';

const { t: tr } = chatPanelMessages;

/** name, topic, project and "Temporary channel": channel owners and admins */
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
      toast.success(tr('channel.saved'));
    },
    onError: (err) => toast.error(tr('saveFailed'), { description: (err as Error).message }),
  });

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate();
      }}
    >
      <Field label={tr('channel.name')}>{(p) => <Input {...p} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={tr('channel.topic')}>{(p) => <Textarea {...p} value={topic} maxLength={250} rows={2} onChange={(e) => setTopic(e.target.value)} />}</Field>
      {projects.length > 0 && (
        <Field label={tr('channel.project')}>
          {(p) => (
            <Select {...p} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{tr('channel.wholeOrg')}</option>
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
          {tr('channel.save')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The channel's options in the right sidebar (PLQ-464): what used to hide under the header's "⋯"
 * menu and the "Channel details" dialog: notifications, members, the channel's settings, how its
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
      toast.success(c.archivedAt ? tr('channel.archived', { name: c.name }) : tr('channel.restored', { name: c.name }));
    },
    onError: (err) => toast.error(tr('failed'), { description: (err as Error).message }),
  });
  const add = useMutation({
    mutationFn: () => chatApi.addMembers(channel.id, adding),
    onSuccess: () => {
      invalidate();
      setAdding([]);
      setShowAdd(false);
      toast.success(tr('channel.added'));
    },
    onError: (err) => toast.error(tr('channel.addFailed'), { description: (err as Error).message }),
  });
  const remove = useMutation({
    mutationFn: (m: Mention) => chatApi.removeMember(channel.id, m),
    onSuccess: invalidate,
    onError: (err) => toast.error(tr('channel.removeFailed'), { description: (err as Error).message }),
  });
  const leave = useMutation({
    mutationFn: () => chatApi.leave(channel.id),
    onSuccess: () => {
      invalidate();
      setConfirm(null);
      toast.success(tr('channel.left', { name: channel.name }));
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error(tr('leaveFailed'), { description: (err as Error).message }),
  });

  const canInvite = !archived && (channel.isMember || canManage);
  const canLeave = channel.isMember && !channel.isDefault;
  const canArchive = canManage && !channel.isDefault;
  const router = channelRouterSettings(channel.agentRouter);
  const project = channel.projectId ? projects.find((p) => p.id === channel.projectId) : undefined;
  const slotProps = { channelId: channel.id, channelName: channel.name, canWrite, archived, projectId: channel.projectId };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="truncate text-base font-semibold">#{channel.name}</p>
        {channel.topic && <p className="text-sm text-pretty text-muted">{channel.topic}</p>}
        <p className="text-xs text-subtle">
          {kindSentence(channel)}
          {project && tr('channel.projectLine', { name: project.name })}
        </p>
      </div>

      <div className="divide-y divide-border border-y border-border">
        {channel.isMember && (
          <Disclosure title={tr('notifications')} trailing={LEVEL_LABELS[effectiveLevel(channel)]} defaultOpen storageKey="chat.options.notifications">
            <NotificationLevelField channel={channel} label={tr('notifyMe')} />
          </Disclosure>
        )}

        <Disclosure title={tr('members')} trailing={<span className="tabular-nums">{channel.memberCount}</span>} defaultOpen storageKey="chat.options.members">
          <div className="space-y-3">
            {canInvite &&
              (showAdd ? (
                <div className="space-y-2 rounded-xl border border-border p-3">
                  <MemberPicker candidates={candidates} value={adding} onChange={setAdding} exclude={(members.data ?? []).map((m) => ({ kind: m.kind, id: m.id }))} autoFocus />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setShowAdd(false)}>
                      {tr('cancel')}
                    </Button>
                    <Button variant="primary" size="sm" disabled={!adding.length} loading={add.isPending} onClick={() => add.mutate()}>
                      {adding.length > 0 ? tr('channel.addCount', { count: adding.length }) : tr('channel.add')}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button variant="outline" size="sm" icon={<UserPlus className="size-4" />} onClick={() => setShowAdd(true)}>
                  {tr('channel.addMembers')}
                </Button>
              ))}
            {members.isLoading ? (
              <div className="grid place-items-center py-6">
                <Spinner />
              </div>
            ) : members.isError ? (
              <p className="text-xs text-danger">{tr('membersFailed', { error: (members.error as Error).message })}</p>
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
          <Disclosure title={tr('channel.settings')} storageKey="chat.options.settings">
            <ChannelSettingsForm channel={channel} />
          </Disclosure>
        )}

        {/* idea F3: opt-in answers without an @mention */}
        <Disclosure
          title={tr('channel.router')}
          trailing={<Badge tone={router.enabled ? 'success' : 'neutral'}>{router.enabled ? tr('channel.on') : tr('channel.off')}</Badge>}
          storageKey="chat.options.router"
        >
          <RouterSettings channel={channel} canManage={canManage} members={members.data} />
        </Disclosure>

        {/* other modules' sections (the agents module: the channel's autonomy level) */}
        {slotEntries('channel.options').length > 0 && <ModuleSlot name="channel.options" props={slotProps} />}

        {showRunner && (
          <Disclosure title={tr('whereAgentsWork')} trailing={channel.agentRunner ? tr('pickedComputer') : tr('byDefault')} storageKey="chat.options.runner">
            <RunnerField channel={channel} label={tr('computer')} />
          </Disclosure>
        )}

        <Disclosure title={tr('appearance')} storageKey="chat.options.appearance">
          <AppearanceSection />
        </Disclosure>
      </div>

      {(canLeave || canArchive) && (
        <div className="flex flex-wrap gap-2">
          {canLeave && (
            <Button variant="outline" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirm('leave')}>
              {tr('channel.leave')}
            </Button>
          )}
          {canArchive &&
            (archived ? (
              <Button variant="outline" size="sm" icon={<ArchiveRestore className="size-4" />} loading={archive.isPending} onClick={() => archive.mutate(false)}>
                {tr('channel.restore')}
              </Button>
            ) : (
              <Button variant="outline" size="sm" icon={<Archive className="size-4" />} onClick={() => setConfirm('archive')}>
                {tr('channel.archive')}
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
        title={tr('channel.leaveTitle', { name: channel.name })}
        description={channel.kind === 'private' ? tr('channel.leavePrivate') : tr('channel.leavePublic')}
        confirmLabel={tr('leave')}
      />
      <ConfirmDialog
        open={confirm === 'archive'}
        onClose={() => setConfirm(null)}
        onConfirm={() => archive.mutate(true)}
        loading={archive.isPending}
        danger
        title={tr('channel.archiveTitle', { name: channel.name })}
        description={tr('channel.archiveHint')}
        confirmLabel={tr('channel.archiveConfirm')}
      />
    </div>
  );
}
