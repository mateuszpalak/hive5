import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Forward, LogOut, Play, Plus, RotateCcw, ShieldCheck, SquareTerminal, X } from 'lucide-react';
import { AGENT_REPLY_STYLES, agentReplyStyleOf, type AgentReplyStyle, type ChatConversationImport, type ChatConversationSummary, type Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Disclosure, Field, Select, Spinner, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { importDetails } from '../components/ImportedConversationBar';
import { effectiveLevel, LEVEL_LABELS } from '../components/NotificationMenu';
import { conversationLabel, mainTabLabel } from '../conversations';
import { fullDateLabel } from '../format';
import { useLookup } from '../hooks';
import type { ChannelSummary, ConversationList } from '../types';
import { AppearanceSection, kindSentence, MemberRow, NotificationLevelField, RunnerField } from './fields';
import { chatPanelMessages } from './messages';

const { t: tr, rich } = chatPanelMessages;

/** the DM's tabs (PLQ-407) as the panel needs them; null: the conversation has no tabs */
export interface DmTabsOptions {
  list: ConversationList | undefined;
  /** the tab on screen (undefined: the main tab) */
  current: ChatConversationSummary | undefined;
  canWrite: boolean;
  creating: boolean;
  onNew(): void;
  onSelect(id: Id | null): void;
  onClose(c: ChatConversationSummary): void;
  onArchive(c: ChatConversationSummary): void;
  onReopen(c: ChatConversationSummary): void;
}

/** the imported Claude Code conversation on screen (PLQ-436) */
export interface DmImportOptions {
  meta: ChatConversationImport;
  mine: boolean;
  busy: boolean;
  onContinue(): void;
}

/** F10: "Simple / Technical": the person's own setting for every agent (Settings → profile) */
function ReplyStyleField() {
  const { settings, updateSettings } = useSession();
  const value = agentReplyStyleOf(settings);
  const set = (s: AgentReplyStyle | null) =>
    void updateSettings({ agentReplyStyle: s } as Record<string, unknown>).then(
      () => toast.success(s ? tr('dm.replyStyleSaved', { style: tr(`dm.style.${s}`).toLowerCase() }) : tr('dm.replyStyleDefault')),
      (err: unknown) => toast.error(tr('dm.replyStyleFailed'), { description: err instanceof Error ? err.message : String(err) }),
    );
  return (
    <Field label={tr('dm.replyStyle')} help={tr('dm.replyStyleHint')}>
      {(p) => (
        <Select {...p} value={value ?? ''} onChange={(e) => set((e.target.value || null) as AgentReplyStyle | null)}>
          <option value="">{tr('dm.replyStyleAuto')}</option>
          {AGENT_REPLY_STYLES.map((s) => (
            <option key={s} value={s}>
              {tr(`dm.style.${s}`)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function ImportSection({ meta, mine, busy, onContinue }: DmImportOptions) {
  const lookup = useLookup();
  const continued = Boolean(meta.continuedAt);
  return (
    <section aria-labelledby="dm-import-title" className="space-y-2 rounded-xl border border-border bg-surface p-3 text-sm">
      <div className="flex items-start gap-2">
        <SquareTerminal className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id="dm-import-title" className="font-medium">
            {tr('dm.imported')}
          </h3>
          <p className="text-xs break-words text-muted">{importDetails(meta)}</p>
          <p className="text-xs text-subtle">
            {mine ? tr('dm.importedByMe') : tr('dm.importedBy', { name: lookup.userName(meta.importedBy) })} · {fullDateLabel(meta.importedAt)}
          </p>
        </div>
        <Badge tone={continued ? 'success' : 'neutral'}>{continued ? tr('dm.continued') : tr('dm.previewOnly')}</Badge>
      </div>
      <p className="text-xs text-muted">{continued ? tr('dm.continuedHint') : mine ? tr('dm.mineHint') : tr('dm.otherHint')}</p>
      {mine && !continued && (
        <Button variant="primary" size="sm" icon={<Play className="size-4" />} loading={busy} onClick={onContinue}>
          {tr('dm.continue')}
        </Button>
      )}
    </section>
  );
}

function TabRow({ label, action }: { label: string; action: React.ReactNode }) {
  return (
    <li className="flex min-h-control-md items-center gap-2 px-3 py-1">
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {action}
    </li>
  );
}

function TabsSection({ list, current, canWrite, creating, onNew, onSelect, onClose, onArchive, onReopen }: DmTabsOptions) {
  const all = list?.conversations ?? [];
  const closed = all.filter((c) => c.hidden && !c.archivedAt && c.id !== current?.id);
  const archived = all.filter((c) => c.archivedAt && c.id !== current?.id);
  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-2">
        <p className="text-xs text-muted">{rich('dm.onScreen', { name: <span className="font-medium text-fg">{current ? conversationLabel(current) : mainTabLabel()}</span> })}</p>
        <div className="flex flex-wrap gap-2">
          {canWrite && (
            <Button variant="outline" size="sm" icon={<Plus className="size-4" />} loading={creating} onClick={onNew}>
              {tr('dm.newTab')}
            </Button>
          )}
          {current && (
            <Button variant="outline" size="sm" icon={<X className="size-4" />} onClick={() => onClose(current)} title={tr('dm.closeTabTitle')}>
              {tr('dm.closeTab')}
            </Button>
          )}
          {current && canWrite && !current.archivedAt && (
            <Button variant="outline" size="sm" icon={<Archive className="size-4" />} onClick={() => onArchive(current)}>
              {tr('dm.archive')}
            </Button>
          )}
        </div>
      </div>
      {closed.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted">{tr('dm.closedTabs')}</h4>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {closed.map((c) => (
              <TabRow
                key={c.id}
                label={conversationLabel(c)}
                action={
                  <Button variant="ghost" size="icon-sm" aria-label={tr('dm.reopen', { name: conversationLabel(c) })} title={tr('dm.reopenTitle')} onClick={() => onReopen(c)}>
                    <RotateCcw className="size-4" />
                  </Button>
                }
              />
            ))}
          </ul>
        </div>
      )}
      {archived.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted">{tr('dm.archived')}</h4>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {archived.map((c) => (
              <TabRow
                key={c.id}
                label={conversationLabel(c)}
                action={
                  canWrite ? (
                    <Button variant="ghost" size="icon-sm" aria-label={tr('dm.restore', { name: conversationLabel(c) })} title={tr('dm.restoreTitle')} onClick={() => onReopen(c)}>
                      <ArchiveRestore className="size-4" />
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => onSelect(c.id)}>
                      {tr('dm.read')}
                    </Button>
                  )
                }
              />
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-subtle">{tr('dm.tabsHint')}</p>
    </div>
  );
}

/**
 * The options of a private conversation (1:1 or group DM) in the right sidebar (PLQ-465) — what used
 * to hide under the header's "⋯" menu and the "Conversation details" dialog. DM membership is identity
 * (D14): nobody is added to a DM, a mentioned agent answers as a guest for that one message; the
 * content stays with the members (D11).
 */
export function DmOptions({
  channel,
  title,
  agentId,
  showRunner,
  tabs,
  imported,
  onHandoff,
}: {
  channel: ChannelSummary;
  /** the conversation's name as the header shows it */
  title: string;
  /** a 1:1 DM with an agent: its id */
  agentId: Id | null;
  showRunner: boolean;
  tabs: DmTabsOptions | null;
  imported: DmImportOptions | null;
  /** "Hand off…" to the agent (null: not offered) */
  onHandoff: (() => void) | null;
}) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const group = channel.kind === 'group_dm';
  const members = useQuery({ queryKey: chatKeys.members(channel.id), queryFn: () => chatApi.members(channel.id) });
  const leave = useMutation({
    mutationFn: () => chatApi.leave(channel.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      setConfirmLeave(false);
      toast.success(tr('dm.left'));
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error(tr('leaveFailed'), { description: (err as Error).message }),
  });
  const openTabs = (tabs?.list?.conversations ?? []).filter((c) => !c.hidden && !c.archivedAt).length;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="text-base font-semibold break-words">{title}</p>
        <p className="text-xs text-subtle">{kindSentence(channel)}</p>
      </div>

      {onHandoff && (
        <Button variant="outline" size="sm" icon={<Forward className="size-4" />} onClick={onHandoff}>
          {tr('dm.handoff')}
        </Button>
      )}

      {imported && <ImportSection {...imported} />}

      <div className="divide-y divide-border border-y border-border">
        {channel.isMember && (
          <Disclosure title={tr('notifications')} trailing={LEVEL_LABELS[effectiveLevel(channel)]} defaultOpen storageKey="chat.dm-options.notifications">
            <NotificationLevelField channel={channel} label={tr('notifyMe')} />
          </Disclosure>
        )}

        <Disclosure title={tr('members')} trailing={<span className="tabular-nums">{channel.memberCount}</span>} defaultOpen={group} storageKey={`chat.dm-options.members.${channel.kind}`}>
          <div className="space-y-3">
            {members.isLoading ? (
              <div className="grid place-items-center py-6">
                <Spinner />
              </div>
            ) : members.isError ? (
              <p className="text-xs text-danger">{tr('membersFailed', { error: (members.error as Error).message })}</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                {(members.data ?? []).map((m) => (
                  <MemberRow key={`${m.kind}:${m.id}`} m={m} isMe={m.kind === 'user' && m.id === user.id} canRemove={false} onRemove={() => {}} />
                ))}
              </ul>
            )}
            {/* D14: membership of a DM is its identity — guests answer one message, nobody joins */}
            <p className="text-xs text-muted">
              {tr('dm.membership')}
              {group ? tr('dm.membershipGroup') : ''}
            </p>
            {/* D11: the content stays with the members */}
            <p className="flex gap-2 text-xs text-muted">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {tr('dm.privacy')}
            </p>
          </div>
        </Disclosure>

        {tabs && (
          <Disclosure title={tr('dm.tabs')} trailing={<span className="tabular-nums">{openTabs + 1}</span>} storageKey="chat.dm-options.tabs">
            <TabsSection {...tabs} />
          </Disclosure>
        )}

        {agentId && (
          <Disclosure title={tr('dm.howReply')} storageKey="chat.dm-options.reply-style">
            <ReplyStyleField />
          </Disclosure>
        )}

        {showRunner && (
          <Disclosure title={tr('whereAgentWorks')} trailing={channel.agentRunner ? tr('pickedComputer') : tr('byDefault')} storageKey="chat.dm-options.runner">
            <RunnerField channel={channel} label={tr('computer')} />
          </Disclosure>
        )}

        <Disclosure title={tr('appearance')} storageKey="chat.options.appearance">
          <AppearanceSection />
        </Disclosure>
      </div>

      {group && channel.isMember && (
        <Button variant="outline" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirmLeave(true)}>
          {tr('dm.leave')}
        </Button>
      )}

      <ConfirmDialog
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => leave.mutate()}
        loading={leave.isPending}
        danger
        title={tr('dm.leaveTitle')}
        description={tr('dm.leaveHint')}
        confirmLabel={tr('leave')}
      />
    </div>
  );
}
