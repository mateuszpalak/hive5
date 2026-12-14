import { X } from 'lucide-react';
import { Button } from '@/ui';
import { ChatProfileView } from '../components/ChatProfileDialog';
import { closeChatProfile, useChatProfile } from '../profile-panel';
import { chatPeopleMessages } from './messages';

const { t } = chatPeopleMessages;

export function ProfileAside() {
  const shown = useChatProfile();
  if (!shown) return null;
  const { target } = shown;
  return (
    <aside aria-label={target.kind === 'agent' ? t('agentProfile') : t('personProfile')} className="flex w-80 shrink-0 flex-col border-l border-line bg-panel">
      <div className="flex shrink-0 justify-end px-3 pt-3">
        <Button variant="ghost" size="icon-sm" aria-label={t('closeProfile')} title={t('closeProfile')} onClick={() => closeChatProfile(true)}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 scrollbar-thin">
        <ChatProfileView key={`${target.kind}:${target.id}`} target={target} />
      </div>
    </aside>
  );
}
