import { useMemo } from 'react';
import { AlarmClock, Forward, ListTodo, Sparkles, Square } from 'lucide-react';
import type { Attachment, Id } from '@hive/contracts';
import { toast } from '@/ui';
import { chatMessages } from './messages';

const { t } = chatMessages;
import type { NameLookup } from './format';
import { openReminderDialog } from './reminders/hooks';
import type { SlashCommand } from './slash';
import type { ChannelSummary, ChatMessage, Directory } from './types';

/** Agent replies still streaming that I may stop: the ones started by my turn (moderators: all). */
export function stoppableRuns(messages: ChatMessage[], me: Id, moderator: boolean): ChatMessage[] {
  return messages.filter((m) => m.author.kind === 'agent' && m.metadata?.['streaming'] === true && !m.deletedAt && (moderator || m.metadata?.['actingUserId'] === me));
}

export function stopTitle(runs: ChatMessage[], lookup: NameLookup): string {
  const names = [...new Set(runs.map((m) => lookup.actorName(m.author)))];
  return t('stopTitle', { names: names.join(', ') });
}

/** The skill request inserted by the "/" menu: the agent sees its skills by name in its instructions. */
export function skillRequest(slug: string): string {
  return t('skillRequest', { slug });
}

interface Options {
  channel: ChannelSummary | undefined;
  directory: Directory | undefined;
  /** agents that are members of the conversation */
  memberAgentIds: Id[];
  /** the agent of a 1:1 conversation (answers without a mention) */
  dmAgentId: Id | null;
  messages: ChatMessage[];
  post: (body: string, attachments?: Attachment[]) => Promise<ChatMessage | null>;
  openTask: (m: ChatMessage) => void;
  openHandoff: (v: { prompt: string; agentId: Id | null }) => void;
  /** set while an agent works on my turn */
  onStop: (() => void) | null;
}

/** "/" commands of a conversation: existing actions (task, handoff, reminder, stop) + skills of its agents. */
export function useComposerCommands(o: Options): SlashCommand[] {
  const { channel, directory, memberAgentIds, dmAgentId, messages, post, openTask, openHandoff, onStop } = o;
  const memberKey = memberAgentIds.join(',');
  return useMemo(() => {
    if (!channel) return [];
    const actions: SlashCommand[] = [
      {
        name: t('cmd.task.name'),
        aliases: ['task', 'zadanie'],
        title: t('cmd.task.title'),
        description: t('cmd.task.description'),
        group: 'actions',
        icon: <ListTodo />,
        run: async ({ body }) => {
          if (body) {
            const sent = await post(body);
            if (!sent) return false;
            openTask(sent);
            return;
          }
          const last = [...messages].reverse().find((m) => m.author.kind !== 'system' && !m.deletedAt && !m.pending && m.metadata?.['streaming'] !== true);
          if (!last) {
            toast.info(t('cmd.task.empty'), { description: t('cmd.task.emptyHint') });
            return false;
          }
          openTask(last);
        },
      },
      {
        name: t('cmd.handoff.name'),
        aliases: ['handoff', 'zleć', 'zlec'],
        title: t('cmd.handoff.title'),
        description: t('cmd.handoff.description'),
        group: 'actions',
        icon: <Forward />,
        run: ({ text, mentions }) => {
          const agentId = dmAgentId ?? mentions.find((m) => m.kind === 'agent')?.id ?? null;
          openHandoff({ prompt: text, agentId });
        },
      },
      {
        name: t('cmd.remind.name'),
        aliases: ['remind', 'przypomnij'],
        title: t('cmd.remind.title'),
        description: t('cmd.remind.description'),
        group: 'actions',
        icon: <AlarmClock />,
        run: ({ text }) => openReminderDialog({ mode: 'note', note: text }),
      },
      ...(onStop
        ? [
            {
              name: 'stop',
              aliases: ['zatrzymaj'],
              title: t('cmd.stop.title'),
              description: t('cmd.stop.description'),
              group: 'actions',
              icon: <Square />,
              instant: true,
              run: () => onStop(),
            } satisfies SlashCommand,
          ]
        : []),
    ];
    const agentIds = [...new Set([...(dmAgentId ? [dmAgentId] : []), ...memberAgentIds])];
    const skills: SlashCommand[] = agentIds.flatMap((id) => {
      const agent = directory?.agents.find((a) => a.id === id);
      if (!agent) return [];
      return (agent.skills ?? []).map((slug) => ({
        name: slug,
        title: agent.name,
        description: t('cmd.skill.description', { agent: agent.name, slug }),
        group: 'skills' as const,
        icon: <Sparkles />,
        // a 1:1 agent answers every message; elsewhere the request is addressed with a mention
        insert:
          id === dmAgentId
            ? { text: skillRequest(slug).replace(/^./, (c) => c.toUpperCase()) }
            : { text: `@${agent.name} ${skillRequest(slug)}`, mention: { kind: 'agent' as const, id: agent.id, name: agent.name } },
      }));
    });
    return [...actions, ...skills];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel?.id, directory, memberKey, dmAgentId, messages, post, openTask, openHandoff, onStop]);
}
