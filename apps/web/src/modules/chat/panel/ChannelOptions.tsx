import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, LogOut } from 'lucide-react';
import { ModuleSlot, useSession } from '@/shell';
import { Button, ConfirmDialog, Field, Input, Select, Textarea, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { TtlField } from '../dialogs/TtlField';
import type { ChannelSummary } from '../types';
import { kindSentence } from './fields';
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
 * The channel's options (PLQ-464), in the "Channel settings" dialog opened from the header's name
 * and its "…" menu (D61, D78): the channel's settings (name, topic, project, temporary channel) and
 * leaving or archiving (both confirmed), plus the options of other modules (slot `channel.options`,
 * D82: "Always plan first"). Nothing else (D78): the autonomy level is the composer's chip (D82),
 * the chain brake Settings → Agents, notifications the bell, members the Members button, the
 * chat look Settings → Appearance (D75).
 */
export function ChannelOptions({ channel, canManage }: { channel: ChannelSummary; canManage: boolean }) {
  const { org, projects } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<null | 'leave' | 'archive'>(null);
  const archived = Boolean(channel.archivedAt);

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

  const canLeave = channel.isMember && !channel.isDefault;
  const canArchive = canManage && !channel.isDefault;
  const project = channel.projectId ? projects.find((p) => p.id === channel.projectId) : undefined;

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

      {canManage && <ChannelSettingsForm channel={channel} />}

      {/* D82: options other modules keep for the channel, e.g. "Always plan first" */}
      <ModuleSlot name="channel.options" props={{ channelId: channel.id, channelName: channel.name, canWrite: channel.isMember && !archived, archived, projectId: channel.projectId }} />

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
