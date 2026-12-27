import { useCallback, useMemo } from 'react';
import { MAX_PINNED_AGENTS, pinAgentPatch, pinnedAgentsOf, type Id, errorMessage } from '@hive/contracts';
import { Pin, PinOff } from 'lucide-react';
import { toast, type MenuItem } from '@/ui';
import { useSession } from './session';
import { shellMessages } from './messages';

export interface PinnedAgentsApi {
  pinned: Id[];
  isPinned(agentId: Id): boolean;
  setPinned(agentId: Id, pin: boolean): void;
}

export function usePinnedAgents(): PinnedAgentsApi {
  const { settings, org, updateSettings } = useSession();
  const pinned = useMemo(() => pinnedAgentsOf(settings, org.id), [settings, org.id]);
  const setPinned = useCallback(
    (agentId: Id, pin: boolean) => {
      if (pin && !pinned.includes(agentId) && pinned.length >= MAX_PINNED_AGENTS) {
        toast.error(shellMessages.t('pins.full', { count: MAX_PINNED_AGENTS }), { description: shellMessages.t('pins.fullBody') });
        return;
      }
      updateSettings(pinAgentPatch(settings, org.id, agentId, pin)).catch((err: unknown) => toast.error(shellMessages.t('pins.failed'), { description: errorMessage(err) }));
    },
    [pinned, settings, org.id, updateSettings],
  );
  return { pinned, isPinned: (id) => pinned.includes(id), setPinned };
}

export function pinAgentLabel(pinned: boolean): string {
  return pinned ? shellMessages.t('pins.unpin') : shellMessages.t('pins.pin');
}

export function pinAgentMenuItem(pins: PinnedAgentsApi, agentId: Id): MenuItem {
  const pinned = pins.isPinned(agentId);
  return {
    label: pinAgentLabel(pinned),
    icon: pinned ? <PinOff /> : <Pin />,
    onSelect: () => pins.setPinned(agentId, !pinned),
  };
}
