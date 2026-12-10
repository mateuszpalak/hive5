import type { ChatConversationSummary, Id } from '@hive/contracts';
import { PlushArt } from '@/ui';
import { conversationLabel } from '../conversations';
import { chatViewMessages } from '../view.messages';
import { welcomeArt } from '../welcome-art';
import { ChannelIcon } from './ChannelIcon';
import type { ChannelViewModel } from './channel-view-model';

const { t } = chatViewMessages;

const sentence = (text: string | null | undefined, before: string, after: string) => (text ? `${before}${text.replace(/[.!?]?$/, '.')}${after}` : '');

export function ChannelWelcome({ vm, conversationId }: { vm: ChannelViewModel; conversationId: Id | null }) {
  const { agentPeer, direct, title, channel } = vm;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <PlushArt src={welcomeArt(agentPeer)} className="mb-1" />
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-balance">
          {conversationId
            ? t('welcome.newTab', { name: title })
            : agentPeer
              ? t('welcome.agent', { name: agentPeer.name })
              : direct
                ? t('welcome.dm', { name: title })
                : t('welcome.channel', { name: channel.name })}
        </h2>
        <p className="mx-auto max-w-sm text-sm text-pretty text-muted">
          {conversationId
            ? agentPeer
              ? t('welcome.newTabAgent', { name: agentPeer.name })
              : t('welcome.newTabHint')
            : agentPeer
              ? t('welcome.agentHint', { role: sentence(agentPeer.role, '', ' ') })
              : direct
                ? t('welcome.dmHint')
                : t('welcome.channelHint', { topic: sentence(channel.topic, '', ' ') })}
        </p>
      </div>
    </div>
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
