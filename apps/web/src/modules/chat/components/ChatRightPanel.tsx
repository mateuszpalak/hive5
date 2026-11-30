import { useCallback, useEffect, useId, useRef, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { PersonProfileCard, RightPanel, slotEntries, useRightPanel, type ProfileTarget } from '@/shell';
import { Button, Card } from '@/ui';
import { closeChatProfile, profileHref, useChatProfile } from '../profile-panel';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** the conversation's own content of the right sidebar (its options, PLQ-464/465) */
export interface ChatPanelOptions {
  title: string;
  content: ReactNode;
}

/**
 * The chat's right sidebar (PLQ-444): EITHER the profile someone clicked in the conversation
 * (PLQ-463) OR the conversation's own options. The profile sits on top: "Back" / Esc goes back to
 * the options; without options it closes the sidebar. Closing the sidebar or changing the channel
 * forgets the profile.
 */
export function ChatRightPanel({ channelId, options = null }: { channelId: Id; options?: ChatPanelOptions | null }) {
  const profile = useChatProfile();
  const { open } = useRightPanel();

  useEffect(() => () => closeChatProfile(), [channelId]);
  useEffect(() => {
    if (!open) closeChatProfile();
  }, [open]);

  if (profile)
    return (
      <RightPanel title={profile.target.kind === 'agent' ? tr('profile.agent') : tr('profile.person')}>
        <ChatProfileView key={`${profile.target.kind}:${profile.target.id}`} target={profile.target} backTo={options?.title ?? null} />
      </RightPanel>
    );
  if (options) return <RightPanel title={options.title}>{options.content}</RightPanel>;
  return null;
}

function ChatProfileView({ target, backTo }: { target: ProfileTarget; backTo: string | null }) {
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { setOpen } = useRightPanel();
  const navigate = useNavigate();
  const back = useCallback(() => {
    closeChatProfile(true);
    // nothing of the conversation's own to go back to: close the sidebar instead of leaving it empty
    if (backTo === null) setOpen(false);
  }, [backTo, setOpen]);

  // focus moves to the profile so the keyboard follows the click
  useEffect(() => root.current?.focus({ preventScroll: true }), []);

  // Esc inside the profile goes back (window capture: before the sidebar's and the phone sheet's own Esc)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !root.current?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [back]);

  const Agent = target.kind === 'agent' ? slotEntries('profile.agent')[0]?.component : undefined;
  return (
    <div ref={root} tabIndex={-1} role="region" aria-labelledby={titleId} data-chat-profile={target.kind} className="space-y-4 outline-none">
      {/* without options of its own the sidebar's close button is the way out (and Esc) */}
      {backTo && (
        <Button variant="ghost" size="sm" className="-ml-2" icon={<ArrowLeft className="size-4" />} onClick={back} title="Esc">
          {tr('profile.back', { name: backTo })}
        </Button>
      )}
      {target.kind === 'user' ? (
        <Card>
          <PersonProfileCard userId={target.id} titleId={titleId} heading="h3" fullProfileLabel={tr('profile.full')} />
        </Card>
      ) : Agent ? (
        <Agent agentId={target.id} titleId={titleId} />
      ) : (
        <Card className="space-y-3 p-4 text-sm">
          <h3 id={titleId} className="font-semibold">
            {tr('profile.agent')}
          </h3>
          <Button size="sm" variant="outline" icon={<ExternalLink className="size-3.5" />} onClick={() => void navigate({ to: profileHref(target) })}>
            {tr('profile.full')}
          </Button>
        </Card>
      )}
    </div>
  );
}
