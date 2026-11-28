import { useMemo } from 'react';
import { AlarmClock, Forward, ListTodo, Sparkles, Square } from 'lucide-react';
import type { Attachment, Id } from '@hive/contracts';
import { toast } from '@/ui';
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
  return `Zatrzymaj odpowiedź: ${names.join(', ')} (Esc)`;
}

/** The skill request inserted by the „/” menu — the agent sees its skills by name in its instructions. */
export function skillRequest(slug: string): string {
  return `użyj skilla „${slug}”: `;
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

/** „/” commands of a conversation: existing actions (task, handoff, reminder, stop) + skills of its agents. */
export function useComposerCommands(o: Options): SlashCommand[] {
  const { channel, directory, memberAgentIds, dmAgentId, messages, post, openTask, openHandoff, onStop } = o;
  const memberKey = memberAgentIds.join(',');
  return useMemo(() => {
    if (!channel) return [];
    const actions: SlashCommand[] = [
      {
        name: 'zadanie',
        title: 'Utwórz zadanie',
        description: 'Wyśle tekst i zrobi z niego zadanie; bez tekstu: z ostatniej wiadomości',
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
            toast.info('Napisz, czego ma dotyczyć zadanie', { description: 'Np. /zadanie Przygotować raport za listopad' });
            return false;
          }
          openTask(last);
        },
      },
      {
        name: 'zleć',
        aliases: ['zlec'],
        title: 'Zleć wykonanie…',
        description: 'Poproś osobę z wolnym limitem, by agent zrobił to na jej koncie',
        group: 'actions',
        icon: <Forward />,
        run: ({ text, mentions }) => {
          const agentId = dmAgentId ?? mentions.find((m) => m.kind === 'agent')?.id ?? null;
          openHandoff({ prompt: text, agentId });
        },
      },
      {
        name: 'przypomnij',
        title: 'Przypomnij mi',
        description: 'Przypomnienie z tym tekstem, tylko dla Ciebie',
        group: 'actions',
        icon: <AlarmClock />,
        run: ({ text }) => openReminderDialog({ mode: 'note', note: text }),
      },
      ...(onStop
        ? [
            {
              name: 'stop',
              aliases: ['zatrzymaj'],
              title: 'Zatrzymaj agenta',
              description: 'Przerywa odpowiedź, nad którą agent teraz pracuje (też Esc)',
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
        description: `${agent.name} użyje skilla ${slug}`,
        group: 'skills' as const,
        icon: <Sparkles />,
        // a 1:1 agent answers every message; elsewhere the request is addressed with a mention
        insert:
          id === dmAgentId
            ? { text: skillRequest(slug).replace(/^u/, 'U') }
            : { text: `@${agent.name} ${skillRequest(slug)}`, mention: { kind: 'agent' as const, id: agent.id, name: agent.name } },
      }));
    });
    return [...actions, ...skills];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel?.id, directory, memberKey, dmAgentId, messages, post, openTask, openHandoff, onStop]);
}
