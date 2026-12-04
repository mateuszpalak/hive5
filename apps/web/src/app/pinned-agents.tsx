import { useCallback, useMemo } from 'react';
import { pinAgentPatch, pinnedAgentsOf, type Id } from '@hive/contracts';
import { Pin, PinOff } from 'lucide-react';
import { toast, type MenuItem } from '@/ui';
import { useSession } from './session';
import { shellMessages } from './messages';

export interface PinnedAgentsApi {
  /** the agents pinned to the top of the chat sidebar in the current org, in order */
  pinned: Id[];
  isPinned(agentId: Id): boolean;
  /** pin (at the end) or unpin; saved in the person's settings on every device (D71) */
  setPinned(agentId: Id, pin: boolean): void;
}

/** D71: "Pin to sidebar" / "Unpin" for agents (chat sidebar tiles, DM rows, agent cards and page). */
export function usePinnedAgents(): PinnedAgentsApi {
  const { settings, org, updateSettings } = useSession();
  const pinned = useMemo(() => pinnedAgentsOf(settings, org.id), [settings, org.id]);
  const setPinned = useCallback(
    (agentId: Id, pin: boolean) => {
      updateSettings(pinAgentPatch(settings, org.id, agentId, pin)).catch((err: unknown) => toast.error(shellMessages.t('pins.failed'), { description: (err as Error).message }));
    },
    [settings, org.id, updateSettings],
  );
  return { pinned, isPinned: (id) => pinned.includes(id), setPinned };
}

/** "Pin to sidebar" / "Unpin from sidebar" */
export function pinAgentLabel(pinned: boolean): string {
  return pinned ? shellMessages.t('pins.unpin') : shellMessages.t('pins.pin');
}

/** The "Pin to sidebar" / "Unpin from sidebar" entry of an agent's "…" menu. */
export function pinAgentMenuItem(pins: PinnedAgentsApi, agentId: Id): MenuItem {
  const pinned = pins.isPinned(agentId);
  return {
    label: pinAgentLabel(pinned),
    icon: pinned ? <PinOff /> : <Pin />,
    onSelect: () => pins.setPinned(agentId, !pinned),
  };
}
