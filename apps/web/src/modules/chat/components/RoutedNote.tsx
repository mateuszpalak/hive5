import { Route } from 'lucide-react';
import { messageRouting } from '@hive/contracts';
import type { ChatMessage } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/**
 * Idea F3: an agent reply nobody asked for by name (the channel's router picked it) says why it
 * answers, so people can tell a routed reply from an @mention.
 */
export function RoutedNote({ m }: { m: Pick<ChatMessage, 'author' | 'metadata'> }) {
  const routing = m.author.kind === 'agent' ? messageRouting(m.metadata) : null;
  if (!routing) return null;
  return (
    <p className="mt-1 flex min-w-0 items-start gap-1.5 text-xs text-muted" title={tr('routed.title', { percent: Math.round(routing.score * 100) })}>
      <Route className="mt-0.5 size-3.5 shrink-0 text-subtle" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium text-fg/80">{tr('routed.reason')}</span> {routing.reason}
      </span>
    </p>
  );
}
