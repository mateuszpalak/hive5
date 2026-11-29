import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Forward, LogOut, Play, Plus, RotateCcw, ShieldCheck, SquareTerminal, X } from 'lucide-react';
import {
  AGENT_REPLY_STYLE_LABELS,
  AGENT_REPLY_STYLES,
  CHANNEL_NOTIFICATION_LEVEL_LABELS,
  agentReplyStyleOf,
  type AgentReplyStyle,
  type ChatConversationImport,
  type ChatConversationSummary,
  type Id,
} from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Disclosure, Field, Select, Spinner, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { importDetails } from '../components/ImportedConversationBar';
import { effectiveLevel } from '../components/NotificationMenu';
import { conversationLabel, MAIN_TAB_LABEL } from '../conversations';
import { fullDateLabel } from '../format';
import { useLookup } from '../hooks';
import type { ChannelSummary, ConversationList } from '../types';
import { AppearanceSection, kindSentence, MemberRow, NotificationLevelField, RunnerField } from './fields';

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

/** F10: „Prosto / Technicznie” — the person's own setting for every agent (Ustawienia → profil) */
function ReplyStyleField() {
  const { settings, updateSettings } = useSession();
  const value = agentReplyStyleOf(settings);
  const set = (s: AgentReplyStyle | null) =>
    void updateSettings({ agentReplyStyle: s } as Record<string, unknown>).then(
      () => toast.success(s ? `Agenci odpowiedzą Ci: ${AGENT_REPLY_STYLE_LABELS[s].toLowerCase()}` : 'Agenci odpowiedzą Ci swoim stylem'),
      (err: unknown) => toast.error('Nie udało się zapisać stylu odpowiedzi', { description: err instanceof Error ? err.message : String(err) }),
    );
  return (
    <Field label="Styl odpowiedzi" help="Twoje ustawienie dla wszystkich agentów, nie tylko w tej rozmowie.">
      {(p) => (
        <Select {...p} value={value ?? ''} onChange={(e) => set((e.target.value || null) as AgentReplyStyle | null)}>
          <option value="">Jak agent uzna</option>
          {AGENT_REPLY_STYLES.map((s) => (
            <option key={s} value={s}>
              {AGENT_REPLY_STYLE_LABELS[s]}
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
            Zaimportowana z Claude Code
          </h3>
          <p className="text-xs break-words text-muted">{importDetails(meta)}</p>
          <p className="text-xs text-subtle">
            {mine ? 'Zaimportowano przez Ciebie' : `Zaimportował(a) ${lookup.userName(meta.importedBy)}`} · {fullDateLabel(meta.importedAt)}
          </p>
        </div>
        <Badge tone={continued ? 'success' : 'neutral'}>{continued ? 'Kontynuowana' : 'Tylko podgląd'}</Badge>
      </div>
      <p className="text-xs text-muted">
        {continued
          ? 'Agent kontynuuje tę sesję Claude Code na urządzeniu osoby, która ją zaimportowała, w tym samym folderze i na jej limicie Claude.'
          : mine
            ? 'Historia jest kopią do odczytu. „Kontynuuj w Hive5” wznowi sesję na Twoim urządzeniu, w tym samym folderze, na Twoim limicie Claude.'
            : 'Historia jest kopią do odczytu. Kontynuować może osoba, która zaimportowała rozmowę.'}
      </p>
      {mine && !continued && (
        <Button variant="primary" size="sm" icon={<Play className="size-4" />} loading={busy} onClick={onContinue}>
          Kontynuuj w Hive5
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
        <p className="text-xs text-muted">
          Na ekranie: <span className="font-medium text-fg">{current ? conversationLabel(current) : MAIN_TAB_LABEL}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {canWrite && (
            <Button variant="outline" size="sm" icon={<Plus className="size-4" />} loading={creating} onClick={onNew}>
              Nowa karta
            </Button>
          )}
          {current && (
            <Button variant="outline" size="sm" icon={<X className="size-4" />} onClick={() => onClose(current)} title="Tylko u Ciebie — karta zostaje w menu kart">
              Zamknij kartę
            </Button>
          )}
          {current && canWrite && !current.archivedAt && (
            <Button variant="outline" size="sm" icon={<Archive className="size-4" />} onClick={() => onArchive(current)}>
              Archiwizuj
            </Button>
          )}
        </div>
      </div>
      {closed.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted">Zamknięte karty</h4>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {closed.map((c) => (
              <TabRow
                key={c.id}
                label={conversationLabel(c)}
                action={
                  <Button variant="ghost" size="icon-sm" aria-label={`Otwórz ponownie „${conversationLabel(c)}”`} title="Otwórz ponownie" onClick={() => onReopen(c)}>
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
          <h4 className="text-xs font-medium text-muted">Archiwalne</h4>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {archived.map((c) => (
              <TabRow
                key={c.id}
                label={conversationLabel(c)}
                action={
                  canWrite ? (
                    <Button variant="ghost" size="icon-sm" aria-label={`Przywróć „${conversationLabel(c)}”`} title="Przywróć" onClick={() => onReopen(c)}>
                      <ArchiveRestore className="size-4" />
                    </Button>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => onSelect(c.id)}>
                      Czytaj
                    </Button>
                  )
                }
              />
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-subtle">Nazwy i archiwum kart widzą wszyscy w rozmowie; zamknięcie karty dotyczy tylko Ciebie.</p>
    </div>
  );
}

/**
 * The options of a private conversation (1:1 or group DM) in the right sidebar (PLQ-465) — what used
 * to hide under the header's „⋯” menu and the „Szczegóły rozmowy” dialog. DM membership is identity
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
  /** „Zleć wykonanie…” to the agent (null: not offered) */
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
      toast.success('Opuszczono rozmowę');
      void navigate({ to: '/chat' });
    },
    onError: (err) => toast.error('Nie udało się opuścić', { description: (err as Error).message }),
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
          Zleć wykonanie…
        </Button>
      )}

      {imported && <ImportSection {...imported} />}

      <div className="divide-y divide-border border-y border-border">
        {channel.isMember && (
          <Disclosure title="Powiadomienia" trailing={CHANNEL_NOTIFICATION_LEVEL_LABELS[effectiveLevel(channel)]} defaultOpen storageKey="chat.dm-options.notifications">
            <NotificationLevelField channel={channel} label="Powiadamiaj mnie o" />
          </Disclosure>
        )}

        <Disclosure title="Członkowie" trailing={<span className="tabular-nums">{channel.memberCount}</span>} defaultOpen={group} storageKey={`chat.dm-options.members.${channel.kind}`}>
          <div className="space-y-3">
            {members.isLoading ? (
              <div className="grid place-items-center py-6">
                <Spinner />
              </div>
            ) : members.isError ? (
              <p className="text-xs text-danger">Nie udało się wczytać członków. {(members.error as Error).message}</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
                {(members.data ?? []).map((m) => (
                  <MemberRow key={`${m.kind}:${m.id}`} m={m} isMe={m.kind === 'user' && m.id === user.id} canRemove={false} onRemove={() => {}} />
                ))}
              </ul>
            )}
            {/* D14: membership of a DM is its identity — guests answer one message, nobody joins */}
            <p className="text-xs text-muted">
              Skład rozmowy prywatnej się nie zmienia. Agent wspomniany przez @ odpowiada tu jako gość — tylko na tę jedną wiadomość — i nie zostaje członkiem.
              {group ? ' Żeby rozmawiać w innym składzie, zacznij nową rozmowę.' : ''}
            </p>
            {/* D11: the content stays with the members */}
            <p className="flex gap-2 text-xs text-muted">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Treść rozmowy i pracy agentów w niej widzą tylko członkowie. Administratorzy widzą wyłącznie użycie i koszt.
            </p>
          </div>
        </Disclosure>

        {tabs && (
          <Disclosure title="Karty rozmowy" trailing={<span className="tabular-nums">{openTabs + 1}</span>} storageKey="chat.dm-options.tabs">
            <TabsSection {...tabs} />
          </Disclosure>
        )}

        {agentId && (
          <Disclosure title="Jak agent ma Ci odpowiadać" storageKey="chat.dm-options.reply-style">
            <ReplyStyleField />
          </Disclosure>
        )}

        {showRunner && (
          <Disclosure title="Gdzie pracuje agent" trailing={channel.agentRunner ? 'Wybrany komputer' : 'Domyślnie'} storageKey="chat.dm-options.runner">
            <RunnerField channel={channel} label="Komputer" />
          </Disclosure>
        )}

        <Disclosure title="Wygląd rozmowy" storageKey="chat.options.appearance">
          <AppearanceSection />
        </Disclosure>
      </div>

      {group && channel.isMember && (
        <Button variant="outline" size="sm" icon={<LogOut className="size-4" />} onClick={() => setConfirmLeave(true)}>
          Opuść rozmowę
        </Button>
      )}

      <ConfirmDialog
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => leave.mutate()}
        loading={leave.isPending}
        danger
        title="Opuścić rozmowę?"
        description="Aby wrócić, ktoś będzie musiał zacząć z Tobą nową rozmowę. Pozostali nadal zobaczą Twoje wiadomości."
        confirmLabel="Opuść"
      />
    </div>
  );
}
