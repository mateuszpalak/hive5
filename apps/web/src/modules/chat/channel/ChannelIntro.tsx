import type { ChatConversationSummary, Id } from '@hive/contracts';
import { Button, EmptyState } from '@/ui';
import { conversationLabel } from '../conversations';
import { chatViewMessages } from '../view.messages';
import { ChannelIcon } from './ChannelIcon';
import type { ChannelViewModel } from './channel-view-model';

const { t } = chatViewMessages;

const sentence = (text: string | null | undefined, before: string, after: string) => (text ? `${before}${text.replace(/[.!?]?$/, '.')}${after}` : '');

export function ChannelWelcome({ vm, conversationId, onInvite }: { vm: ChannelViewModel; conversationId: Id | null; onInvite?: () => void }) {
  const { agentPeer, direct, title, channel, me, peer, grouped, canManage, isMember } = vm;
  const pictured = Boolean(peer || grouped);
  const canInvite = Boolean(onInvite) && !direct && !conversationId && !channel.archivedAt && (isMember || canManage);
  return (
    <EmptyState
      className="flex-1"
      illustration={pictured ? <ChannelIcon channel={channel} me={me} size="lg" /> : undefined}
      icon={pictured ? undefined : <ChannelIcon channel={channel} me={me} />}
      title={
        conversationId
          ? t('welcome.newTab', { name: title })
          : agentPeer
            ? t('welcome.agent', { name: agentPeer.name })
            : direct
              ? t('welcome.dm', { name: title })
              : t('welcome.channel', { name: channel.name })
      }
      description={
        conversationId
          ? agentPeer
            ? t('welcome.newTabAgent', { name: agentPeer.name })
            : t('welcome.newTabHint')
          : agentPeer
            ? t('welcome.agentHint', { role: sentence(agentPeer.role, '', ' '), name: agentPeer.name })
            : direct
              ? t('welcome.dmHint')
              : t('welcome.channelHint', { topic: sentence(channel.topic, '', ' ') })
      }
      action={
        canInvite ? (
          <>
            <Button variant="neutral" onClick={onInvite}>
              {t('welcome.invite')}
            </Button>
            <Button variant="secondary" onClick={onInvite}>
              {t('welcome.addAgent')}
            </Button>
          </>
        ) : undefined
      }
    />
  );
}

export function ChannelIntro({ vm, currentTab }: { vm: ChannelViewModel; currentTab: ChatConversationSummary | undefined }) {
  const { agentPeer, direct, title, channel, me, peer, grouped } = vm;
  return (
    <div className="flex flex-col items-center px-6 pt-10 pb-6 text-center" data-testid="chat-intro">
      {peer || grouped ? (
        <ChannelIcon channel={channel} me={me} size="xl" />
      ) : (
        <span className="grid size-16 place-items-center rounded-2xl bg-hover">
          <ChannelIcon channel={channel} me={me} size="xl" />
        </span>
      )}
      <h2 className="mt-3 text-lg font-semibold text-balance">{currentTab ? conversationLabel(currentTab) : direct ? title : `#${channel.name}`}</h2>
      <p className="mt-1 max-w-md text-sm text-pretty text-muted">
        {currentTab
          ? t('intro.tab', { name: title, agent: agentPeer ? t('intro.tabAgent') : '' })
          : agentPeer
            ? t('intro.agent', { name: agentPeer.name, role: agentPeer.role ? ` (${agentPeer.role})` : '' })
            : direct
              ? t('intro.dm')
              : t('intro.channel', { name: channel.name, topic: sentence(channel.topic, ' ', '') })}
      </p>
    </div>
  );
}
