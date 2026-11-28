import { useMemo } from 'react';
import type { ChatAppearance, Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { cn } from '@/ui';
import { buildRows, makeLookup } from '../format';
import type { ChatMessage, Directory } from '../types';
import { MessageItem, type MessageActions } from '../components/MessageItem';
import { chatFrameProps } from './appearance';

const OLA: Id = 'preview-ola';
const AGENT: Id = 'preview-agent';
const CHANNEL: Id = 'preview-channel';
const noop = () => {};
const NO_ACTIONS: MessageActions = {
  onReact: noop,
  onEdit: async () => {},
  onDelete: noop,
  onCreateTask: noop,
  onSaveKnowledge: noop,
  onCopyLink: noop,
  onCancelAgent: noop,
};

function sample(id: string, author: ChatMessage['author'], body: string, minutesAgo: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: `preview-${id}`,
    channelId: CHANNEL,
    threadId: null,
    author,
    body,
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ...extra,
  };
}

/**
 * W5: a short made-up conversation drawn by the real MessageItem inside the same frame as the chat,
 * so the preview is exactly what the chat will look like. Purely visual: inert and hidden from
 * screen readers (the choices themselves are labelled).
 */
export function AppearancePreview({ appearance, className }: { appearance: ChatAppearance; className?: string }) {
  const { user } = useSession();
  const directory = useMemo<Directory>(
    () => ({
      users: [
        { id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl ?? null },
        { id: OLA, name: 'Ola Nowak', email: '', avatarUrl: null },
      ],
      agents: [{ id: AGENT, slug: 'team-digest', name: 'Pszczółka', avatar: null, role: 'Agent', status: 'idle' }],
    }),
    [user],
  );
  const lookup = useMemo(() => makeLookup(directory), [directory]);
  const rows = useMemo(() => {
    const me = { kind: 'user', id: user.id } as const;
    return buildRows([
      sample('1', { kind: 'user', id: OLA }, 'Hej! Czy raport z testów jest już gotowy?', 14),
      sample('2', me, 'Prawie, poprawiam jeszcze ostatni wykres.', 12),
      sample('3', me, 'Wrzucę go tutaj za kilka minut.', 11),
      sample('4', { kind: 'agent', id: AGENT }, 'Mogę od razu zebrać wyniki z trzech ostatnich przebiegów i dopisać **krótkie podsumowanie**.', 9, {
        reactions: [{ emoji: '👍', userIds: [OLA] }],
      }),
    ]).filter((r) => r.type === 'message');
  }, [user.id]);
  const frame = chatFrameProps(appearance);
  return (
    <div
      {...frame}
      inert
      aria-hidden
      className={cn(frame.className, 'overflow-hidden rounded-xl border border-border bg-surface py-3 select-none', className)}
    >
      {rows.map((row) =>
        row.type === 'message' ? (
          <MessageItem key={row.key} message={row.message} compact={row.compact} lookup={lookup} directory={directory} actions={NO_ACTIONS} canWrite={false} canModerate={false} preview />
        ) : null,
      )}
    </div>
  );
}
