import { useEffect, useId } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { PersonProfileCard, slotEntries, type ProfileTarget } from '@/shell';
import { Button, Dialog } from '@/ui';
import { closeChatProfile, profileHref, useChatProfile } from '../profile-panel';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/**
 * The profile someone clicked in chat (a name, an avatar, an @mention, a member row; PLQ-463), as a
 * dialog over the conversation (D61: there is no right sidebar). An agent's profile comes from the
 * `profile.agent` slot. Opened from the conversation's details dialog, it stacks on top of it and
 * Esc goes back there. `resetKey` (the channel id, or the page's own key) forgets the profile when it
 * changes.
 */
export function ChatProfileDialog({ resetKey }: { resetKey: string }) {
  const profile = useChatProfile();
  useEffect(() => () => closeChatProfile(), [resetKey]);
  const target = profile?.target ?? null;
  return (
    <Dialog open={target !== null} onClose={() => closeChatProfile()} title={target?.kind === 'agent' ? tr('profile.agent') : tr('profile.person')} size="md">
      {target && <ChatProfileView key={`${target.kind}:${target.id}`} target={target} />}
    </Dialog>
  );
}

function ChatProfileView({ target }: { target: ProfileTarget }) {
  const titleId = useId();
  const navigate = useNavigate();
  const Agent = target.kind === 'agent' ? slotEntries('profile.agent')[0]?.component : undefined;
  return (
    <div data-chat-profile={target.kind} className="space-y-4">
      {target.kind === 'user' ? (
        // a quiet well (D69) instead of a card, like the agent profile beside it
        <div className="overflow-hidden rounded-xl bg-fill">
          <PersonProfileCard userId={target.id} titleId={titleId} heading="h3" fullProfileLabel={tr('profile.full')} onAction={() => closeChatProfile()} />
        </div>
      ) : Agent ? (
        <Agent agentId={target.id} titleId={titleId} />
      ) : (
        <div className="space-y-3 text-sm">
          <h3 id={titleId} className="font-semibold">
            {tr('profile.agent')}
          </h3>
          <Button
            size="sm"
            variant="outline"
            icon={<ExternalLink className="size-3.5" />}
            onClick={() => {
              closeChatProfile();
              void navigate({ to: profileHref(target) });
            }}
          >
            {tr('profile.full')}
          </Button>
        </div>
      )}
    </div>
  );
}
